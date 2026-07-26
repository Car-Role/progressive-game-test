/**
 * An in-memory `NetworkTransport` and the switch that connects them.
 *
 * This is the most valuable test tool in the project. It runs a host and seven
 * clients in a single Vitest process, under configurable latency, jitter and
 * packet loss, with no browser and no signaling server. Convergence,
 * reconnection and — above all — host migration are debugged here, deterministically
 * and in milliseconds. Debugging migration by opening two browser tabs means
 * reproducing a race by hand; the same scenario here is a twelve-line test that
 * fails identically every time.
 *
 * Three properties make that work, and each is a deliberate design decision:
 *
 *  - VIRTUAL TIME. `advance(ms)` moves a counter, never a real timer. A
 *    5000-tick eight-player convergence test finishes in milliseconds and gives
 *    the same answer on every machine. Real `setTimeout` would make the same
 *    test slow, and flaky under CI load.
 *  - SEEDED RANDOMNESS. Jitter and loss come from the project `Rng`, so a
 *    failure at `lossRate: 0.3` is reproducible from the seed alone.
 *  - PER-PAIR ORDERING. See `enqueue` — reliable/ordered data channels never
 *    reorder, so neither does this.
 */

import { Rng, hashString } from '../core/Rng';
import { Ok, assert } from '../core/types';
import type { Result } from '../core/types';
import type { NetMessage } from './protocol';
import { isNetMessage, messageSize } from './protocol';
import type {
  DisconnectReason,
  NetworkTransport,
  PeerId,
  TransportEvents,
  TransportRole,
} from './Transport';

export interface LoopbackConfig {
  /** One-way delay applied to every message, in virtual ms. */
  latencyMs?: number;
  /** Extra uniform delay in [0, jitterMs], drawn per message. */
  jitterMs?: number;
  /** Probability in [0, 1] that a message is dropped instead of scheduled. */
  lossRate?: number;
  seed?: number | string;
  /** Maximum retained log entries. Oldest are discarded past this. */
  logCap?: number;
}

export interface LoopbackLogEntry {
  readonly from: PeerId;
  readonly to: PeerId;
  readonly msg: NetMessage;
  /** Virtual time at which it was delivered. */
  readonly at: number;
}

export interface LoopbackStats {
  /** Messages handed to the hub, whatever became of them. */
  readonly sent: number;
  readonly delivered: number;
  readonly dropped: number;
  /** Total wire bytes of everything sent. The number a bandwidth budget asserts on. */
  readonly bytes: number;
  /** Send counts keyed by `NetMessage['m']`. */
  readonly byKind: Readonly<Record<string, number>>;
}

interface Envelope {
  /** Global monotonic send order. The tie-break that preserves per-pair order. */
  readonly seq: number;
  readonly from: PeerId;
  readonly to: PeerId;
  /** Serialized at send time, parsed at delivery — see `deliver`. */
  readonly wire: string;
  readonly at: number;
}

const DEFAULT_LOG_CAP = 10_000;

/** Guards against a handler that replies to every message it receives. */
const DELIVERY_LIMIT = 1_000_000;

export class LoopbackHub {
  private readonly rng: Rng;
  private readonly latencyMs: number;
  private readonly jitterMs: number;
  private readonly lossRate: number;
  private readonly logCap: number;

  private readonly nodes = new Map<PeerId, LoopbackTransport>();
  private readonly rooms = new Map<PeerId, string>();
  private readonly live = new Set<PeerId>();

  /**
   * Newest scheduled arrival per ordered pair, keyed `from>to`. The clamp in
   * `enqueue` reads and writes this.
   */
  private readonly lastArrival = new Map<string, number>();

  private partA: Set<PeerId> | null = null;
  private partB: Set<PeerId> | null = null;

  private pending: Envelope[] = [];
  private clock = 0;
  private seqCounter = 0;
  private idCounter = 0;

  private sentCount = 0;
  private deliveredCount = 0;
  private droppedCount = 0;
  private byteCount = 0;
  private readonly kindCounts: Record<string, number> = {};
  private readonly logEntries: LoopbackLogEntry[] = [];

  constructor(cfg: LoopbackConfig = {}) {
    this.latencyMs = cfg.latencyMs ?? 0;
    this.jitterMs = cfg.jitterMs ?? 0;
    this.lossRate = cfg.lossRate ?? 0;
    this.logCap = cfg.logCap ?? DEFAULT_LOG_CAP;
    this.rng = new Rng(cfg.seed ?? hashString('loopback-hub'));
    assert(this.latencyMs >= 0 && this.jitterMs >= 0, 'LoopbackHub: negative delay');
    assert(this.logCap > 0, 'LoopbackHub: logCap must be positive');
  }

  // -------------------------------------------------------------------------
  // Construction
  // -------------------------------------------------------------------------

  createTransport(peerId?: PeerId): LoopbackTransport {
    const id = peerId ?? `lb${++this.idCounter}`;
    assert(!this.nodes.has(id), `LoopbackHub: duplicate peer id ${id}`);
    const t = new LoopbackTransport(this, id);
    this.nodes.set(id, t);
    return t;
  }

  // -------------------------------------------------------------------------
  // Virtual clock
  // -------------------------------------------------------------------------

  get now(): number {
    return this.clock;
  }

  /**
   * Deliver everything whose arrival falls in `(clock, clock + ms]`, in
   * `(arrivalTime, sequence)` order, then set the clock to `clock + ms`.
   *
   * Deliveries made during the sweep may enqueue further messages; those are
   * scheduled from the arrival time reached so far and are delivered in this
   * same call if they land inside the window. That is what lets a request/response
   * exchange be driven by one `advance` of the round trip.
   */
  advance(ms: number): void {
    assert(ms >= 0, `LoopbackHub.advance: negative ms ${ms}`);
    const target = this.clock + ms;
    this.drain(target);
    this.clock = target;
  }

  /**
   * Deliver every pending message immediately, ignoring latency, and leave the
   * clock untouched. For tests that assert on *what* arrived rather than *when*.
   */
  flush(): void {
    this.drain(null);
  }

  private drain(until: number | null): void {
    for (let n = 0; n < DELIVERY_LIMIT; n++) {
      const idx = this.nextIndex(until);
      if (idx < 0) return;
      const e = this.pending[idx];
      if (e === undefined) return;
      this.pending.splice(idx, 1);
      if (until !== null && e.at > this.clock) this.clock = e.at;
      this.deliver(e);
    }
    throw new Error(
      'LoopbackHub: delivery limit exceeded — a handler is echoing every message it receives',
    );
  }

  /** Index of the earliest deliverable envelope by `(at, seq)`, or -1. */
  private nextIndex(until: number | null): number {
    let best = -1;
    let bestAt = 0;
    let bestSeq = 0;
    for (let i = 0; i < this.pending.length; i++) {
      const e = this.pending[i];
      if (e === undefined) continue;
      if (until !== null && e.at > until) continue;
      if (best < 0 || e.at < bestAt || (e.at === bestAt && e.seq < bestSeq)) {
        best = i;
        bestAt = e.at;
        bestSeq = e.seq;
      }
    }
    return best;
  }

  // -------------------------------------------------------------------------
  // Fault injection
  // -------------------------------------------------------------------------

  /**
   * Hard-drop a peer: no `Bye`, no close handshake, in-flight traffic discarded.
   * This is how a host crash is simulated, and it is the trigger for every
   * host-migration test. Survivors are notified with `'timeout'`, which is how a
   * real crash presents — the tab is gone, so nothing announces it.
   *
   * The notification is synchronous rather than latency-delayed: detection in
   * production is a keepalive timeout whose duration is a session-layer concern,
   * not a transport one, and a test that needs that delay can `advance` first.
   */
  kill(peerId: PeerId): void {
    const victim = this.nodes.get(peerId);
    if (victim === undefined || !this.live.has(peerId)) return;
    this.live.delete(peerId);
    this.dropPending((e) => e.from === peerId || e.to === peerId);
    for (const [otherId, other] of this.nodes) {
      if (otherId === peerId) continue;
      if (other.hasPeer(peerId)) other.notifyLost(peerId, 'timeout');
    }
    victim.markDead();
  }

  /**
   * Split the mesh. Traffic between `a` and `b` is dropped; traffic within each
   * group, and to any peer in neither group, is unaffected.
   *
   * Links are intentionally NOT torn down and no disconnect fires. That is the
   * realistic split-brain: both halves believe the mesh is intact until a
   * keepalive lapses, and each may elect its own host in the meantime. Firing
   * disconnects here would make the simultaneous-claim test impossible to write.
   */
  partition(a: PeerId[], b: PeerId[]): void {
    this.partA = new Set(a);
    this.partB = new Set(b);
    this.dropPending((e) => this.isSplit(e.from, e.to));
  }

  heal(): void {
    this.partA = null;
    this.partB = null;
  }

  private isSplit(from: PeerId, to: PeerId): boolean {
    const a = this.partA;
    const b = this.partB;
    if (a === null || b === null) return false;
    return (a.has(from) && b.has(to)) || (b.has(from) && a.has(to));
  }

  private dropPending(match: (e: Envelope) => boolean): void {
    const keep: Envelope[] = [];
    for (const e of this.pending) {
      if (match(e)) this.droppedCount++;
      else keep.push(e);
    }
    this.pending = keep;
  }

  // -------------------------------------------------------------------------
  // Instrumentation
  // -------------------------------------------------------------------------

  get stats(): LoopbackStats {
    return {
      sent: this.sentCount,
      delivered: this.deliveredCount,
      dropped: this.droppedCount,
      bytes: this.byteCount,
      byKind: { ...this.kindCounts },
    };
  }

  /** Delivered messages, oldest first, capped at `logCap`. */
  get log(): readonly LoopbackLogEntry[] {
    return this.logEntries;
  }

  get pendingCount(): number {
    return this.pending.length;
  }

  // -------------------------------------------------------------------------
  // Called by LoopbackTransport
  // -------------------------------------------------------------------------

  /** @internal Register an opened transport and link it to its room-mates. */
  open(id: PeerId, room: string): void {
    this.rooms.set(id, room);
    this.live.add(id);
    for (const otherId of this.live) {
      if (otherId === id || this.rooms.get(otherId) !== room) continue;
      const a = this.nodes.get(id);
      const b = this.nodes.get(otherId);
      if (a === undefined || b === undefined) continue;
      a.notifyFound(otherId);
      b.notifyFound(id);
    }
  }

  /**
   * @internal Accept a message for delivery.
   *
   * ORDERING GUARANTEE: the scheduled arrival is clamped so it is never earlier
   * than the newest arrival already scheduled for the same ordered pair, and ties
   * are broken by global send sequence. A reliable/ordered WebRTC data channel
   * never reorders within a pair, so neither does this — even at `jitterMs: 500`.
   * Without the clamp, jitter would reorder freely and tests would start passing
   * on interleavings that cannot occur in production. A test that green-lights
   * impossible behaviour is worse than no test, because it is trusted.
   *
   * Note that ordering is per-pair only. Nothing is promised about the relative
   * arrival of a message A->C and a message B->C, and nothing should be.
   */
  send(from: PeerId, to: PeerId, msg: NetMessage): void {
    this.sentCount++;
    this.byteCount += messageSize(msg);
    this.kindCounts[msg.m] = (this.kindCounts[msg.m] ?? 0) + 1;

    const sender = this.nodes.get(from);
    if (sender === undefined || !this.live.has(from) || !this.live.has(to) || !sender.hasPeer(to)) {
      this.droppedCount++;
      return;
    }
    if (this.isSplit(from, to)) {
      this.droppedCount++;
      return;
    }
    // Both draws happen for every routable message, in a fixed order, so the
    // sequence of RNG values depends only on the seed and the send order.
    const lost = this.rng.bool(this.lossRate);
    const jitter = this.rng.int(0, this.jitterMs + 1);
    if (lost) {
      this.droppedCount++;
      return;
    }

    const key = `${from}>${to}`;
    const earliest = this.lastArrival.get(key);
    let at = this.clock + this.latencyMs + jitter;
    if (earliest !== undefined && at < earliest) at = earliest;
    this.lastArrival.set(key, at);
    this.pending.push({ seq: ++this.seqCounter, from, to, wire: JSON.stringify(msg), at });
  }

  /** @internal */
  unlink(a: PeerId, b: PeerId, reason: DisconnectReason): void {
    const ta = this.nodes.get(a);
    const tb = this.nodes.get(b);
    if (ta?.hasPeer(b) === true) ta.notifyLost(b, reason);
    if (tb?.hasPeer(a) === true) tb.notifyLost(a, reason);
    this.dropPending((e) => (e.from === a && e.to === b) || (e.from === b && e.to === a));
  }

  /** @internal */
  retire(id: PeerId): void {
    this.live.delete(id);
    this.rooms.delete(id);
  }

  private deliver(e: Envelope): void {
    const target = this.nodes.get(e.to);
    if (target === undefined || !this.live.has(e.to) || !target.hasPeer(e.from)) {
      this.droppedCount++;
      return;
    }
    // Parsed from the string captured at send time, so each receiver gets its own
    // copy. A real data channel cannot share object identity, and a harness that
    // does would hide the class of bug where two peers mutate one state tree —
    // and would let a non-JSON-safe payload through unnoticed.
    const msg = JSON.parse(e.wire) as NetMessage;
    this.deliveredCount++;
    this.logEntries.push({ from: e.from, to: e.to, msg, at: e.at });
    if (this.logEntries.length > this.logCap) {
      this.logEntries.splice(0, this.logEntries.length - this.logCap);
    }
    target.receive(e.from, msg);
  }
}

/**
 * A transport bound to a `LoopbackHub`. Obtain one from `hub.createTransport()`.
 *
 * Unlike PeerJS there is no signaling round trip, so `host` and `join` resolve
 * synchronously-ish (a resolved promise) and every transport in the same room is
 * mutually connected the moment it opens. That is the one place the model is
 * simpler than production; connection *failure* is exercised via `kill` and
 * `partition` rather than by faking a signaling handshake.
 */
export class LoopbackTransport implements NetworkTransport {
  private handlers: Partial<TransportEvents> = {};
  private readonly peerSet = new Set<PeerId>();
  private roleValue: TransportRole = 'offline';
  private opened = false;

  constructor(
    private readonly hub: LoopbackHub,
    private readonly id: PeerId,
  ) {}

  get role(): TransportRole {
    return this.roleValue;
  }

  get self(): PeerId | null {
    return this.opened ? this.id : null;
  }

  get peers(): readonly PeerId[] {
    return [...this.peerSet];
  }

  setHandlers(h: Partial<TransportEvents>): void {
    this.handlers = { ...this.handlers, ...h };
  }

  host(room: string): Promise<Result<PeerId>> {
    return Promise.resolve(this.openAs('host', room));
  }

  join(room: string): Promise<Result<PeerId>> {
    return Promise.resolve(this.openAs('client', room));
  }

  send(to: PeerId, msg: NetMessage): void {
    if (!this.opened) return;
    this.hub.send(this.id, to, msg);
  }

  broadcast(msg: NetMessage, except?: PeerId): void {
    if (!this.opened) return;
    for (const peer of this.peerSet) {
      if (peer === except) continue;
      this.hub.send(this.id, peer, msg);
    }
  }

  disconnect(peer?: PeerId): void {
    if (peer === undefined) {
      for (const p of [...this.peerSet]) this.hub.unlink(this.id, p, 'closed');
      return;
    }
    this.hub.unlink(this.id, peer, 'closed');
  }

  close(): void {
    this.disconnect();
    this.opened = false;
    this.roleValue = 'offline';
    this.hub.retire(this.id);
  }

  /** Keeps every existing link, which is the entire point. See `NetworkTransport`. */
  promoteToHost(): Promise<Result<void>> {
    this.roleValue = 'host';
    return Promise.resolve(Ok(undefined));
  }

  // -------------------------------------------------------------------------
  // Hub callbacks
  // -------------------------------------------------------------------------

  /** @internal */
  hasPeer(peer: PeerId): boolean {
    return this.peerSet.has(peer);
  }

  /** @internal */
  notifyFound(peer: PeerId): void {
    if (this.peerSet.has(peer)) return;
    this.peerSet.add(peer);
    this.handlers.onPeerConnected?.(peer);
  }

  /** @internal */
  notifyLost(peer: PeerId, reason: DisconnectReason): void {
    if (!this.peerSet.delete(peer)) return;
    this.handlers.onPeerDisconnected?.(peer, reason);
  }

  /** @internal Killed peers keep their handlers but lose every link, so a stale
   *  reference in a test observes silence rather than throwing. */
  markDead(): void {
    this.peerSet.clear();
    this.opened = false;
    this.hub.retire(this.id);
  }

  /** @internal */
  receive(from: PeerId, msg: NetMessage): void {
    if (!isNetMessage(msg)) {
      this.handlers.onError?.({
        kind: 'protocol',
        message: `Unrecognised packet from ${from}`,
        fatal: false,
      });
      return;
    }
    this.handlers.onMessage?.(from, msg);
  }

  private openAs(role: TransportRole, room: string): Result<PeerId> {
    this.roleValue = role;
    this.opened = true;
    // `onOpen` precedes any `onPeerConnected`, so a session layer can allocate
    // its own identity before it is asked to handle a peer.
    this.handlers.onOpen?.(this.id);
    this.hub.open(this.id, room);
    return Ok(this.id);
  }
}
