/**
 * The wire format. FROZEN after Wave 0.
 *
 * Every byte that crosses a WebRTC data channel is one of the `NetMessage`
 * variants below, discriminated on `m`. Two rules shape the whole file:
 *
 *  1. Everything is JSON. The data channel carries strings, and the same
 *     serializer that produces a save file produces a migration snapshot, so
 *     nothing here may hold a Map, Set, Date, class instance or function.
 *  2. The host is the only authority. Client-supplied identity fields are
 *     advisory; the host overwrites them with the seat the packet arrived on.
 *
 * Message kinds are deliberately over-declared. An unused variant costs a few
 * lines; discovering at Wave 3 that the protocol cannot express host migration
 * costs an edit to a frozen file and invalidates every parallel agent's work.
 */

import type { AssertJson, Json, PlayerId, PlayerNum, Tick } from '../core/types';
import type { AuthoredCommand } from '../core/Commands';
import type { GameEvent } from '../core/Events';
import type { PersistentState } from '../state/GameState';

// ---------------------------------------------------------------------------
// Versioning
// ---------------------------------------------------------------------------

/**
 * Bump this on ANY incompatible change to the shapes in this file — a renamed
 * field, a removed variant, a changed meaning. `Hello` carries the client's
 * value and `Welcome` echoes the host's; a mismatch is answered with
 * `Rejected{ reason: 'versionMismatch' }` rather than being allowed to connect
 * and desync, because a silent desync is diagnosed as "multiplayer is broken"
 * while an explicit refusal is diagnosed as "update the page".
 */
export const PROTOCOL_VERSION = 1;

/**
 * Practical ceiling for a single reliable data-channel message. Browsers will
 * fragment far larger payloads, but SCTP send-buffer stalls above a few hundred
 * KiB are a common cause of a channel that appears open and delivers nothing.
 * `Snapshot` is the only realistic offender; the host checks against this before
 * sending and falls back to a `Delta` stream if a world ever exceeds it.
 */
export const MAX_MESSAGE_BYTES = 256 * 1024;

/**
 * Tiered sync intervals in milliseconds.
 *
 * Tiering exists purely for bandwidth. An 8-player mesh means every host->all
 * broadcast is multiplied by seven; syncing structures and full state at the
 * position rate would put the mesh into the megabits and stall the data channel
 * on ordinary home uplinks. Positions change every frame and matter for feel,
 * structures change rarely and tolerate half a second of staleness.
 */
export const SYNC_RATES = Object.freeze({
  position: 50,
  enemy: 100,
  structure: 500,
  fullState: 5000,
  snapshotOffer: 10000,
  ping: 2000,
});

// ---------------------------------------------------------------------------
// State patches
// ---------------------------------------------------------------------------

/**
 * One mutation against a `PersistentState` tree, addressed by property path.
 *
 * A flat operation list, not a clever structural diff. The reasons are
 * practical: an op list is trivially serializable, trivially assertable in a
 * test ("did the patch touch players.p1.coins?"), inspectable in a log when a
 * client desyncs, and cheap to apply. A bespoke diff format would be smaller on
 * the wire and would cost far more than it saves the first time it disagrees
 * with the applier.
 */
export type PatchSet = { path: (string | number)[]; value: Json };
export type PatchRemove = { path: (string | number)[]; remove: true };
export type PatchOp = PatchSet | PatchRemove;

/**
 * An ordered list of ops. Order matters only where two ops touch overlapping
 * paths; the producer never emits such a pair, which is what lets a receiver
 * apply a patch without a topological sort.
 */
export type StatePatch = PatchOp[];

/** JSON-safety marker for the patch representation. See note at `_NetMessageIsJson`. */
export type _StatePatchIsJson = AssertJson<StatePatch>;

export const isPatchRemove = (op: PatchOp): op is PatchRemove =>
  (op as PatchRemove).remove === true;

// ---------------------------------------------------------------------------
// Session / handshake
// ---------------------------------------------------------------------------

/** Why the host refused to admit a peer. Closed set so the lobby can localize it. */
export type AdmissionReason = 'roomFull' | 'versionMismatch' | 'badToken' | 'banned';

/** One row of the room roster. */
export interface PeerInfo {
  playerId: PlayerId;
  playerNum: PlayerNum;
  name: string;
  avatar: number;
  /** false while a seat is held open for a disconnected player. */
  connected: boolean;
}

export interface HelloMsg {
  m: 'Hello';
  version: number;
  name: string;
  avatar: number;
  /**
   * Opaque bearer token from a previous `Welcome`. Presenting a valid one
   * reclaims the original seat, entity-id namespace and inventory instead of
   * being issued a fresh seat — losing an inventory to a dropped connection is
   * the failure players remember.
   */
  reconnectToken?: string;
}

export interface WelcomeMsg {
  m: 'Welcome';
  version: number;
  playerId: PlayerId;
  /** Assigned seat. Also the entity-id namespace, so it must never be reassigned. */
  playerNum: PlayerNum;
  epoch: number;
  /** Worldgen seed. The client regenerates identical terrain rather than receiving it. */
  worldSeed: number;
  /** Freshly minted; supersedes any token the client presented. */
  reconnectToken: string;
}

export interface RejectedMsg {
  m: 'Rejected';
  version: number;
  reason: AdmissionReason;
}

export interface PeerListMsg {
  m: 'PeerList';
  peers: PeerInfo[];
}

export interface ByeMsg {
  m: 'Bye';
  playerId: PlayerId;
  /**
   * true = the leaver intends to return, so the host keeps the seat and its
   * inventory reserved. false = a deliberate exit and the seat is released.
   */
  holdSeat: boolean;
}

// ---------------------------------------------------------------------------
// Simulation
// ---------------------------------------------------------------------------

export interface CmdMsg {
  m: 'Cmd';
  /**
   * The host MUST overwrite `cmd.by` with the `PlayerId` bound to the seat this
   * packet actually arrived on, and `cmd.at` with its own current tick, before
   * the command reaches any system. Trusting the field as sent would let a
   * client submit `{ by: someoneElse }` and farm XP, coins and items onto
   * another player's sheet — or onto a seat that is not even occupied. The field
   * exists on the wire only so that host-originated commands and rebroadcasts
   * share one type.
   */
  cmd: AuthoredCommand;
}

export interface CmdBatchMsg {
  m: 'CmdBatch';
  /** Same rewrite rule as `Cmd`, applied per element. */
  cmds: AuthoredCommand[];
}

export interface AckMsg {
  m: 'Ack';
  /** Host tick at which these sequences were processed. */
  tick: Tick;
  /**
   * Highest processed input `seq`, keyed by `PlayerId`. A client discards its
   * predicted inputs up to its own entry and replays the rest — that is the
   * whole of reconciliation. Keyed per player rather than per connection so a
   * spectator or migrating host can reason about everyone's progress.
   */
  seqs: Record<string, number>;
}

export interface EventsMsg {
  m: 'Events';
  tick: Tick;
  events: GameEvent[];
}

export interface DeltaMsg {
  m: 'Delta';
  tick: Tick;
  /**
   * The tick this patch was computed against. A client whose local tick is not
   * `baseTick` has missed a patch and must send `ResyncRequest` instead of
   * applying this one — applying a patch to the wrong base is how a desync goes
   * from recoverable to permanent.
   */
  baseTick: Tick;
  patch: StatePatch;
}

/** Why a snapshot was sent. Diagnostic only; the payload is identical for all four. */
export type SnapshotReason = 'join' | 'resync' | 'reconnect' | 'migration';

export interface SnapshotMsg {
  m: 'Snapshot';
  tick: Tick;
  epoch: number;
  /**
   * One payload type serves join, resync, reconnect and host migration. That is
   * the project's one-serializer rule: four features exercise the same encode
   * and decode path, so a bug in any of them is a bug in all four and is found
   * by the first test that covers any one of them.
   */
  state: PersistentState;
  reason: SnapshotReason;
}

export interface ResyncRequestMsg {
  m: 'ResyncRequest';
  /** The last tick the client believes it has applied cleanly. */
  haveTick: Tick;
}

// ---------------------------------------------------------------------------
// Host migration
// ---------------------------------------------------------------------------

export interface SnapshotOfferMsg {
  m: 'SnapshotOffer';
  epoch: number;
  tick: Tick;
  /**
   * Broadcast on `SYNC_RATES.snapshotOffer` so every client permanently holds a
   * recent authoritative state. Migration then costs one message rather than a
   * negotiation, and a host that crashes takes at most one interval of progress
   * with it.
   */
  state: PersistentState;
}

export interface ClaimHostMsg {
  m: 'ClaimHost';
  /**
   * The claimant's intended epoch, i.e. the epoch it observed plus one.
   *
   * TIE-BREAK: when two peers claim at once, the HIGHER `epoch` wins; on equal
   * epoch, the LOWER `playerNum` wins. Both sides evaluate the same rule on the
   * same two values and reach the same answer without further messages, so a
   * split-brain resolves the moment the partition heals. A non-deterministic
   * rule (first-seen, random, RTT) makes it unrecoverable, because each side
   * stays convinced it is the host.
   */
  epoch: number;
  /** The claimant's seat, used as the tie-break key. */
  playerNum: PlayerNum;
  /** Tick of the newest `SnapshotOffer` the claimant holds; reported so peers can
   *  see how much progress a handover will cost. It is NOT part of the tie-break —
   *  making it so would reintroduce ambiguity when two peers hold the same tick. */
  lastSnapshotTick: Tick;
}

export interface ClaimAckMsg {
  m: 'ClaimAck';
  /** Echoed from the claim being answered. */
  epoch: number;
  /** The acknowledging peer's own seat. */
  playerNum: PlayerNum;
  /** false when the acknowledger applied the tie-break and rejected the claim. */
  accept: boolean;
}

// ---------------------------------------------------------------------------
// Ancillary
// ---------------------------------------------------------------------------

export interface PingMsg {
  m: 'Ping';
  /** Sender's `Date.now()`, echoed verbatim in `Pong`. Only the sender's own
   *  clock is ever compared, so no clock synchronization is required. */
  t: number;
}

export interface PongMsg {
  m: 'Pong';
  t: number;
  /** Responder's tick, so a client can estimate how far behind it is running. */
  tick: Tick;
}

export interface ChatMsg {
  m: 'Chat';
  from: PlayerId;
  text: string;
  at: number;
}

// ---------------------------------------------------------------------------
// The union
// ---------------------------------------------------------------------------

export type NetMessage =
  | HelloMsg | WelcomeMsg | RejectedMsg | PeerListMsg | ByeMsg
  | CmdMsg | CmdBatchMsg | AckMsg | EventsMsg | DeltaMsg | SnapshotMsg | ResyncRequestMsg
  | SnapshotOfferMsg | ClaimHostMsg | ClaimAckMsg
  | PingMsg | PongMsg | ChatMsg;

export type NetMessageKind = NetMessage['m'];

/** Narrow a NetMessage to one variant. Saves a cast at every handler. */
export type MessageOf<K extends NetMessageKind> = Extract<NetMessage, { m: K }>;

/**
 * Marker asserting the union is JSON-safe.
 *
 * Declared as a type alias rather than checked against `true`, matching
 * `_PersistentStateIsJson` in `state/GameState.ts`: TypeScript gives interfaces
 * no implicit index signature, so `AssertJson` cannot structurally prove an
 * interface tree and no project type would satisfy it. The enforceable half of
 * the guarantee is the round-trip test in `protocol.test.ts`, which is what
 * actually catches a Map or a Date being smuggled in.
 */
export type _NetMessageIsJson = AssertJson<NetMessage>;

/**
 * The discriminant values, at runtime. Kept adjacent to the union above; the
 * exhaustiveness test in `protocol.test.ts` fails if the two drift apart.
 */
export const NET_MESSAGE_KINDS: readonly NetMessageKind[] = [
  'Hello', 'Welcome', 'Rejected', 'PeerList', 'Bye',
  'Cmd', 'CmdBatch', 'Ack', 'Events', 'Delta', 'Snapshot', 'ResyncRequest',
  'SnapshotOffer', 'ClaimHost', 'ClaimAck',
  'Ping', 'Pong', 'Chat',
] as const;

const KIND_SET: ReadonlySet<string> = new Set<string>(NET_MESSAGE_KINDS);

/**
 * Cheap plausibility check on an inbound packet.
 *
 * Deliberately shallow: it confirms the value is a non-array object carrying a
 * known `m`, and stops there. Deep validation belongs to the host at the command
 * layer, where the rules live and where a rejection can be answered with a
 * `RejectReason` the sender's UI can explain. Duplicating those rules here would
 * mean two places to keep in step and would still not be authoritative.
 *
 * Its actual job is to reject garbage and malicious traffic before it reaches a
 * handler — a data channel is open to whatever the remote peer chooses to send,
 * including `null`, a number, or an object with no discriminant at all, each of
 * which would otherwise throw inside a switch.
 */
export function isNetMessage(x: unknown): x is NetMessage {
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return false;
  const m = (x as { m?: unknown }).m;
  return typeof m === 'string' && KIND_SET.has(m);
}

/**
 * Serialized size in bytes, as the data channel would carry it.
 *
 * UTF-8 byte length, not string length: room names, player names and chat are
 * user-supplied and routinely multi-byte, and a bandwidth budget measured in
 * UTF-16 code units understates them by up to 3x.
 */
export function messageSize(m: NetMessage): number {
  return new TextEncoder().encode(JSON.stringify(m)).length;
}

/** True when a message is too large to send as one reliable data-channel write. */
export const isOversized = (m: NetMessage): boolean => messageSize(m) > MAX_MESSAGE_BYTES;
