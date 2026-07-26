/**
 * The root state contract. FROZEN after Wave 0.
 *
 * Every system, selector, serializer and network message is defined relative to
 * this shape. It is one canonical POJO tree — not state scattered across Phaser
 * objects, and not several stores that have to be kept in step.
 *
 * The `world` / `players` split is the authority boundary:
 *   - `world` is host-authoritative and shared.
 *   - `players[id]` is individual; the owning peer predicts it, the host
 *     validates it.
 *   - `runtime` is deliberately NOT serialized. It holds things that are local
 *     to one peer's session (who am I, am I the host, current latency) and that
 *     must not be copied into a save or a migration snapshot — copying them is
 *     exactly how a restored save ends up believing it is still the host.
 */

import type { AssertJson, PlayerId, PlayerNum, Tick } from '../core/types';
import type { WorldState } from './WorldState';
import type { PlayerState } from './PlayerState';

/**
 * The serializable half. This — and only this — is what `toSnapshot` emits and
 * `fromSnapshot` accepts, which is why saves, host migration, reconnect and
 * JSON export can all share one code path.
 */
export interface PersistentState {
  world: WorldState;
  players: Record<string, PlayerState>;
}

/** Local session facts. Never serialized. */
export interface RuntimeState {
  /** Which player this peer controls. */
  localId: PlayerId;
  localNum: PlayerNum;
  /** True on the authoritative peer. Flips during host migration. */
  isHost: boolean;
  /** Room code, uppercase and normalized. */
  room: string;
  /**
   * Migration epoch. Increments on every successful host handover so a delayed
   * packet from the previous host can be recognised as stale and dropped —
   * without this, a split-brain during migration is unrecoverable.
   */
  epoch: number;
  /** Smoothed round-trip time per remote peer, in ms. Display + lag comp. */
  latency: Record<string, number>;
  /** Wall-clock ms of the last authoritative snapshot, for staleness checks. */
  lastSnapshotAt: number;
  /** True while a modal has keyboard focus; gates world input. */
  inputCaptured: boolean;
  /** Set when the local peer is mid-reconnect and must not act yet. */
  reconnecting: boolean;
}

export interface GameState extends PersistentState {
  runtime: RuntimeState;
}

/**
 * Proof that the persistent half is JSON-safe.
 *
 * Note this asserts `PersistentState`, not `GameState` — `runtime` is
 * intentionally excluded from the guarantee because it is intentionally
 * excluded from serialization.
 */
export type _PersistentStateIsJson = AssertJson<PersistentState>;

// ---------------------------------------------------------------------------
// Accessors
// ---------------------------------------------------------------------------

/**
 * The local player, or throw.
 *
 * Throwing rather than returning null is deliberate: there is no valid moment
 * in a running game where the local player is absent, so a null-return would
 * push a meaningless branch into every caller.
 */
export function localPlayer(s: GameState): PlayerState {
  const p = s.players[s.runtime.localId];
  if (p === undefined) throw new Error(`Local player missing from state: ${s.runtime.localId}`);
  return p;
}

export function playerById(s: GameState, id: PlayerId): PlayerState | undefined {
  return s.players[id];
}

export function playerByNum(s: GameState, num: PlayerNum): PlayerState | undefined {
  for (const p of Object.values(s.players)) {
    if (p.num === num) return p;
  }
  return undefined;
}

/** Connected seats, ascending. Host migration picks the lowest. */
export function connectedSeats(s: GameState): PlayerNum[] {
  return Object.values(s.players)
    .filter((p) => p.connected)
    .map((p) => p.num)
    .sort((a, b) => a - b);
}

export const isHost = (s: GameState): boolean => s.runtime.isHost;
export const now = (s: GameState): Tick => s.world.tick;

/** Max players. P2P mesh reliability degrades past this; documented in README. */
export const MAX_PLAYERS = 8;
