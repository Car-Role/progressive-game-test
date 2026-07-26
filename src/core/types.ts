/**
 * Core type vocabulary. FROZEN after Wave 0 — extend only via the integrator.
 *
 * Everything here is deliberately structural and dependency-free so that every
 * other module in the project can import it without creating a cycle.
 */

// ---------------------------------------------------------------------------
// Serializability
// ---------------------------------------------------------------------------

/** A value that survives `JSON.parse(JSON.stringify(x))` unchanged. */
export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

/**
 * Compile-time proof that `T` is JSON-safe.
 *
 * Used as `type _ = AssertJson<WorldState>` in the state module. This is the
 * guard that keeps a Phaser GameObject, a Map, a Set, a Date, or a function
 * from being smuggled into game state — which matters because one serializer
 * backs saves, host-migration snapshots, reconnect, and JSON export. If state
 * stops being JSON-safe, all four break at once and only at runtime.
 */
export type AssertJson<T> = [T] extends [Json] ? true : { __notJsonSafe: T };

// ---------------------------------------------------------------------------
// Branded primitives
// ---------------------------------------------------------------------------

declare const brand: unique symbol;
/** Nominal typing over a primitive, so an EntityId can't be passed as a PlayerId. */
export type Brand<T, B extends string> = T & { readonly [brand]: B };

/**
 * Globally unique entity handle, namespaced by its creator.
 *
 * Format: `p<playerNum>:<counter>` e.g. `p2:417`. The player-number prefix is
 * what prevents two peers minting the same id during a partition — a real bug
 * class in peer-to-peer builds where every client increments a local counter.
 */
export type EntityId = Brand<string, 'EntityId'>;

/** Stable per-player identity; survives reconnect. */
export type PlayerId = Brand<string, 'PlayerId'>;

/** 1-based seat number in the room (1 = original host). Also the id namespace. */
export type PlayerNum = Brand<number, 'PlayerNum'>;

/** Monotonic simulation tick. The only clock the simulation may read. */
export type Tick = Brand<number, 'Tick'>;

/** Index into the 7x7 land grid, 0..48, row-major. */
export type LandIndex = Brand<number, 'LandIndex'>;

/** Key into the translation table. */
export type I18nKey = Brand<string, 'I18nKey'>;

export const asEntityId = (s: string): EntityId => s as EntityId;
export const asPlayerId = (s: string): PlayerId => s as PlayerId;
export const asPlayerNum = (n: number): PlayerNum => n as PlayerNum;
export const asTick = (n: number): Tick => n as Tick;
export const asLandIndex = (n: number): LandIndex => n as LandIndex;
export const t = (s: string): I18nKey => s as I18nKey;

/**
 * Mint a namespaced entity id.
 *
 * Callers must own a per-player counter; `NetworkSystem` guarantees the
 * `playerNum` is the *authoritative* seat number, not a client-claimed one.
 */
export function makeEntityId(playerNum: PlayerNum, counter: number): EntityId {
  return `p${playerNum}:${counter}` as EntityId;
}

/** Extract the creating seat from an entity id, or null if malformed. */
export function ownerOfEntity(id: EntityId): PlayerNum | null {
  const m = /^p(\d+):\d+$/.exec(id);
  return m?.[1] === undefined ? null : (Number(m[1]) as PlayerNum);
}

// ---------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------

/** Position in world pixels. */
export interface Vec2 {
  x: number;
  y: number;
}

/** Position in tiles (16 world px each). */
export interface TileCoord {
  tx: number;
  ty: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Facing. Order is load-bearing: it matches the asset pack's sprite rows. */
export type Dir = 'down' | 'up' | 'left' | 'right';
export const DIR_ORDER: readonly Dir[] = ['down', 'up', 'left', 'right'] as const;

// ---------------------------------------------------------------------------
// Result — reject, don't throw
// ---------------------------------------------------------------------------

/**
 * Systems return `Result` rather than throwing.
 *
 * The reason is multiplayer: a command that fails host validation must produce
 * a *reason* that can be serialized back to the client that sent it. An
 * exception cannot cross the wire, and a thrown error mid-tick would abort the
 * remaining systems for that frame.
 */
export type Result<T = void, E = RejectReason> = { ok: true; value: T } | { ok: false; error: E };

export const Ok = <T>(value: T): Result<T, never> => ({ ok: true, value });
export const Err = <E>(error: E): Result<never, E> => ({ ok: false, error });
export const OK_VOID: Result<void, never> = { ok: true, value: undefined };

/**
 * Closed set of rejection reasons. Closed rather than free-text so the UI can
 * localize every failure and so tests can assert on the exact cause.
 */
export type RejectReason =
  | 'notFound'
  | 'outOfRange'
  | 'notOwned'
  | 'alreadyDone'
  | 'alreadyDepleted'
  | 'insufficientItems'
  | 'insufficientCoins'
  | 'insufficientEnergy'
  | 'insufficientSkillPoints'
  | 'inventoryFull'
  | 'toolTierTooLow'
  | 'levelTooLow'
  | 'skillLocked'
  | 'recipeLocked'
  | 'notAdjacent'
  | 'occupied'
  | 'invalidPlacement'
  | 'notPermitted'
  | 'onCooldown'
  | 'wrongState'
  | 'notHost'
  | 'stale'
  | 'malformed';

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

/** Recursively readonly. Used for data tables, which must never be mutated. */
export type DeepReadonly<T> = T extends (infer U)[]
  ? readonly DeepReadonly<U>[]
  : T extends object
    ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
    : T;

/** All keys of T whose value extends V. */
export type KeysMatching<T, V> = { [K in keyof T]-?: T[K] extends V ? K : never }[keyof T];

/** Narrow `unknown` in a switch's default branch and fail the build if a
 *  discriminated-union member was forgotten. */
export function assertNever(x: never, context = 'value'): never {
  throw new Error(`Unhandled ${context}: ${JSON.stringify(x)}`);
}

export function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(`Assertion failed: ${message}`);
}
