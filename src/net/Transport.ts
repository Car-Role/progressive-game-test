/**
 * The transport seam. FROZEN after Wave 0.
 *
 * Game systems talk to `NetworkTransport` and never to PeerJS. That indirection
 * is the difference between "add a dedicated server" being a factory swap and
 * being a rewrite: `HostSession`, `ClientSession` and `HostMigration` are all
 * written against this interface, and the three implementations that exist
 * (PeerJS, loopback, offline) are interchangeable at construction.
 *
 * It also means the entire multiplayer stack is testable in one Node process.
 * See `LoopbackTransport.ts` — that is the payoff.
 */

import type { Result } from '../core/types';
import { Ok } from '../core/types';
import type { NetMessage } from './protocol';

/**
 * A transport-level address. NOT a `PlayerId`.
 *
 * The distinction is load-bearing. A `PeerId` identifies a connection and dies
 * with it; a `PlayerId` identifies a person and survives reconnect and host
 * migration. Conflating them is how a reconnecting player ends up with a new
 * seat and an empty inventory.
 */
export type PeerId = string;

export type TransportRole = 'host' | 'client' | 'offline';

export type DisconnectReason = 'closed' | 'timeout' | 'error' | 'kicked';

/**
 * A transport failure, as a plain object rather than an `Error`.
 *
 * Plain because these are surfaced in the lobby UI and, for protocol errors,
 * logged into a diagnostics blob that is JSON — an `Error` loses its stack and
 * its subclass through that path anyway.
 */
export interface TransportError {
  kind: TransportErrorKind;
  message: string;
  /** true when the session cannot continue and the UI must return to the lobby. */
  fatal: boolean;
}

/**
 * `'nat'` is called out separately from `'network'` on purpose.
 *
 * Two peers behind symmetric NATs cannot establish a direct data channel, and
 * this project ships no TURN relay. That is a KNOWN, DOCUMENTED limitation of
 * running peer-to-peer without paid relay infrastructure — roughly one
 * connection attempt in ten on mobile carrier networks. It is a distinct kind so
 * the lobby can say "your network blocks direct connections; try a different
 * network or hotspot" instead of spinning forever on "Connecting…". A hang gets
 * reported as a bug; a named limitation gets understood.
 */
export type TransportErrorKind = 'signaling' | 'network' | 'nat' | 'protocol' | 'internal';

/**
 * Callbacks the session layer installs. All are optional at registration time
 * (`setHandlers` takes a `Partial`) so a test can subscribe to one event.
 */
export interface TransportEvents {
  onMessage(from: PeerId, msg: NetMessage): void;
  onPeerConnected(peer: PeerId): void;
  onPeerDisconnected(peer: PeerId, reason: DisconnectReason): void;
  onError(err: TransportError): void;
  onOpen(selfPeerId: PeerId): void;
}

export interface NetworkTransport {
  /** Claim `room` as host. Resolves with this peer's own address. */
  host(room: string): Promise<Result<PeerId>>;
  /** Connect to an existing `room` as a client. */
  join(room: string): Promise<Result<PeerId>>;
  /**
   * Fire-and-forget. Sending to an unknown or closed peer is a no-op, not an
   * error: peers vanish asynchronously and every caller guarding for it would
   * duplicate the check the transport already has to make.
   */
  send(to: PeerId, msg: NetMessage): void;
  broadcast(msg: NetMessage, except?: PeerId): void;
  /** Drop one peer, or every peer when called with no argument. */
  disconnect(peer?: PeerId): void;
  /** Tear the transport down for good. Idempotent. */
  close(): void;
  readonly role: TransportRole;
  readonly self: PeerId | null;
  readonly peers: readonly PeerId[];
  setHandlers(h: Partial<TransportEvents>): void;
  /**
   * Become the host without tearing down existing connections.
   *
   * Migration hinges on this. Rebuilding the mesh would drop every peer and
   * restart the handshake, which is indistinguishable from the host crash that
   * triggered the migration in the first place.
   */
  promoteToHost(): Promise<Result<void>>;
}

/**
 * Single-player, running through the multiplayer code path.
 *
 * The point is that there is no second path. `HostSession` constructs an
 * `OfflineTransport` and otherwise behaves exactly as it does with eight peers,
 * so single-player exercises command validation, event dispatch and
 * serialization identically. When single-player gets its own bypass, multiplayer
 * becomes the special case, stops being exercised by day-to-day play, and rots.
 */
export class OfflineTransport implements NetworkTransport {
  readonly role: TransportRole = 'offline';
  private handlers: Partial<TransportEvents> = {};
  private selfId: PeerId | null = null;
  private closed = false;

  get self(): PeerId | null {
    return this.selfId;
  }

  /** Always empty. There is nobody else. */
  get peers(): readonly PeerId[] {
    return [];
  }

  setHandlers(h: Partial<TransportEvents>): void {
    this.handlers = { ...this.handlers, ...h };
  }

  host(room: string): Promise<Result<PeerId>> {
    return Promise.resolve(this.open(room));
  }

  /**
   * Succeeds, and joins nothing. A caller that offers "join" in offline mode has
   * a UI bug; failing here would only convert it into an unexplained error toast.
   */
  join(room: string): Promise<Result<PeerId>> {
    return Promise.resolve(this.open(room));
  }

  send(): void {
    /* no peers */
  }

  broadcast(): void {
    /* no peers */
  }

  disconnect(): void {
    /* no peers */
  }

  close(): void {
    this.closed = true;
    this.selfId = null;
  }

  /** Already the sole authority. */
  promoteToHost(): Promise<Result<void>> {
    return Promise.resolve(Ok(undefined));
  }

  private open(room: string): Result<PeerId> {
    if (this.closed) this.closed = false;
    // Synthetic and deterministic — offline sessions have no signaling server to
    // allocate an address, but the session layer still keys state by `self`.
    this.selfId = `offline:${room}`;
    this.handlers.onOpen?.(this.selfId);
    return Ok(this.selfId);
  }
}
