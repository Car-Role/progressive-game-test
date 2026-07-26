/**
 * The one serializer. FROZEN after Wave 0.
 *
 * Four features ride on this file: localStorage/IndexedDB saves,
 * host-migration snapshots, reconnect restore, and user-facing JSON
 * export/import. There is deliberately no separate "snapshot format" —
 * `toSnapshot` IS the serializer. Host migration is the hardest feature in the
 * project and it is far safer riding an already-tested save path than a second
 * bespoke one that only executes when a host drops.
 *
 * The consequence is that `fromSnapshot` cannot trust its input. The same
 * function accepts bytes off a peer connection, bytes off disk written by an
 * older build, and a file a player hand-edited in Notepad. It validates and
 * returns `Result`; it never throws.
 */

import type { AssertJson, Result } from '../core/types';
import { Err, Ok } from '../core/types';
import type { PersistentState } from './GameState';
import { MAX_PLAYERS } from './GameState';
import type { WorldState } from './WorldState';
import type { PlayerState } from './PlayerState';
import { CURRENT_SCHEMA_VERSION, migrateSnapshot, needsMigration } from './migrate';

/**
 * Current schema version.
 *
 * Re-exported from `migrate.ts` rather than declared here: the version number
 * and the migration chain that produces it must be edited in the same commit,
 * so they live in the same file. Keeping the dependency one-way
 * (serialize -> migrate) also keeps the two files free of a cycle.
 */
export const SAVE_VERSION: number = CURRENT_SCHEMA_VERSION;

/** Versions this build can load, either directly or via migration. */
const OLDEST_LOADABLE_VERSION = 1;

/** Number of land parcels; a save with any other count is not this game. */
const LAND_COUNT = 49;

export interface Snapshot {
  v: number;
  tick: number;
  world: WorldState;
  players: Record<string, PlayerState>;
}

/**
 * A rejection with enough detail to be actionable.
 *
 * `path` is not optional decoration. Save corruption was the most-reported
 * problem in the game this one succeeds, and an unhelpful "save corrupt"
 * message is precisely what turns a recoverable file into a lost one — a player
 * (or a support thread) can repair `players.p3.health` by hand.
 */
export interface SerializeError {
  kind: 'badJson' | 'unknownVersion' | 'schemaMismatch' | 'corruptField' | 'migrationFailed';
  message: string;
  path?: string;
}

const fail = (
  kind: SerializeError['kind'],
  message: string,
  path?: string,
): Result<never, SerializeError> => Err(path === undefined ? { kind, message } : { kind, message, path });

// ---------------------------------------------------------------------------
// Deep copy
// ---------------------------------------------------------------------------

/**
 * Structural deep copy.
 *
 * `structuredClone` is preferred where present: it is native, it does not
 * round-trip through a string, and it preserves `undefined` inside arrays,
 * which a JSON round-trip converts to `null`. The JSON fallback exists for
 * older WebViews and for any test runner without the global — it is
 * behaviourally equivalent for this state tree because the tree is provably
 * JSON-safe (`AssertJson`), so there is nothing in it that JSON would drop.
 */
function deepCopy<T>(v: T): T {
  if (typeof structuredClone === 'function') return structuredClone(v);
  return JSON.parse(JSON.stringify(v)) as T;
}

// ---------------------------------------------------------------------------
// Canonical serialization
// ---------------------------------------------------------------------------

/**
 * Append a canonical JSON encoding of `v` to `out`.
 *
 * Object keys are sorted, so the encoding depends on the *contents* of a state
 * tree and not on the order two peers happened to insert keys. That property is
 * what makes `stateChecksum` usable as a convergence assertion, and what makes
 * exported saves diff cleanly in a text editor.
 *
 * Non-finite numbers encode as `null`, matching `JSON.stringify`. This keeps
 * the function total: a checksum must be computable even for state that
 * validation is about to reject.
 */
function writeCanonical(v: unknown, out: string[]): void {
  if (v === undefined || v === null) {
    out.push('null');
  } else if (typeof v === 'number') {
    out.push(Number.isFinite(v) ? JSON.stringify(v) : 'null');
  } else if (typeof v === 'boolean') {
    out.push(v ? 'true' : 'false');
  } else if (typeof v === 'string') {
    out.push(JSON.stringify(v));
  } else if (Array.isArray(v)) {
    out.push('[');
    for (let i = 0; i < v.length; i++) {
      if (i > 0) out.push(',');
      writeCanonical(v[i], out);
    }
    out.push(']');
  } else if (typeof v === 'object') {
    const rec = v as Record<string, unknown>;
    const keys = Object.keys(rec)
      .filter((k) => rec[k] !== undefined)
      .sort();
    out.push('{');
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i] as string;
      if (i > 0) out.push(',');
      out.push(JSON.stringify(k), ':');
      writeCanonical(rec[k], out);
    }
    out.push('}');
  } else {
    // Functions and symbols cannot occur in JSON-safe state; encoding them as
    // null rather than throwing keeps this function total.
    out.push('null');
  }
}

function canonicalJson(v: unknown): string {
  const out: string[] = [];
  writeCanonical(v, out);
  return out.join('');
}

// ---------------------------------------------------------------------------
// Checksum
// ---------------------------------------------------------------------------

/**
 * 64-bit FNV-1a over the canonical encoding, as 16 hex digits.
 *
 * FNV-1a rather than a library: this value is asserted on by the multiplayer
 * convergence tests, so it must be pinned forever and auditable at a glance,
 * and a dependency that changes its output in a minor release would silently
 * invalidate every recorded expectation.
 *
 * JavaScript has no exact 64-bit integer arithmetic, so two independent 32-bit
 * FNV-1a lanes are run with different offset bases and concatenated. That is
 * not a true 64-bit FNV, but it is a well-defined 64-bit function with roughly
 * 2^-32 collision probability per lane, which is ample for detecting
 * divergence between two peers' state.
 */
export function stateChecksum(s: PersistentState): string {
  const text = canonicalJson({ world: s.world, players: s.players });
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x85ebca6b) >>> 0;
  }
  // Mix the length in so that two inputs differing only by trailing structure
  // that hashes to the same lane values still separate.
  h1 = Math.imul(h1 ^ text.length, 0x01000193) >>> 0;
  h2 = Math.imul(h2 ^ text.length, 0x85ebca6b) >>> 0;
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

// ---------------------------------------------------------------------------
// Snapshot / restore
// ---------------------------------------------------------------------------

/**
 * Capture state as a transferable snapshot.
 *
 * The copy is deep, not a reference: a snapshot handed to a peer during host
 * migration must not alias the live tree, or the outgoing host's remaining
 * ticks would mutate the bytes already in flight.
 */
export function toSnapshot(s: PersistentState): Snapshot {
  return {
    v: SAVE_VERSION,
    tick: s.world.tick,
    world: deepCopy(s.world),
    players: deepCopy(s.players),
  };
}

export function cloneState(s: PersistentState): PersistentState {
  return { world: deepCopy(s.world), players: deepCopy(s.players) };
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const isFinite_ = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Numeric world fields that must be finite. */
const WORLD_NUMBERS = ['version', 'seed', 'tick', 'timeOfDay', 'dayCount', 'weatherUntil'] as const;

/** Numeric player fields that must be finite. */
const PLAYER_NUMBERS = [
  'avatar', 'x', 'y', 'land', 'health', 'maxHealthBase', 'energy', 'maxEnergyBase',
  'level', 'xp', 'skillPoints', 'prestige', 'coins', 'banked', 'lastSeenAt',
] as const;

/**
 * Validate an untrusted snapshot and produce state.
 *
 * Every numeric check rejects `NaN` and `Infinity` explicitly. A NaN in a vital
 * propagates through every arithmetic operation that touches it, is persisted
 * as `null` by `JSON.stringify`, and reloads as a different corruption — by the
 * time a player notices, every backup is poisoned too. Rejecting at the door is
 * the only point at which this is recoverable.
 */
export function fromSnapshot(snap: Snapshot): Result<PersistentState, SerializeError> {
  const root: unknown = snap;
  if (!isRecord(root)) return fail('schemaMismatch', 'Snapshot is not an object', '');

  const v = root['v'];
  if (!isFinite_(v) || !Number.isInteger(v)) {
    return fail('unknownVersion', `Save version is missing or not an integer: ${String(v)}`, 'v');
  }
  if (v < OLDEST_LOADABLE_VERSION || v > SAVE_VERSION) {
    return fail(
      'unknownVersion',
      v > SAVE_VERSION
        ? `This save is from a newer version of the game (save v${v}, this build reads up to v${SAVE_VERSION})`
        : `Unknown save version v${v}`,
      'v',
    );
  }

  const tick = root['tick'];
  if (!isFinite_(tick) || !Number.isInteger(tick) || tick < 0) {
    return fail('corruptField', `tick must be a non-negative integer, got ${String(tick)}`, 'tick');
  }

  const world = root['world'];
  if (!isRecord(world)) return fail('schemaMismatch', 'world is missing or not an object', 'world');
  const players = root['players'];
  if (!isRecord(players)) {
    return fail('schemaMismatch', 'players is missing or not an object', 'players');
  }

  const worldErr = validateWorld(world);
  if (worldErr !== null) return Err(worldErr);
  const playersErr = validatePlayers(players);
  if (playersErr !== null) return Err(playersErr);

  // Copy on the way out for the same reason as on the way in: the caller must
  // not end up sharing structure with a network buffer or a parsed file.
  return Ok({
    world: deepCopy(world) as unknown as WorldState,
    players: deepCopy(players) as unknown as Record<string, PlayerState>,
  });
}

function validateWorld(world: Record<string, unknown>): SerializeError | null {
  const lands = world['lands'];
  if (!Array.isArray(lands)) {
    return { kind: 'schemaMismatch', message: 'world.lands is missing or not an array', path: 'world.lands' };
  }
  if (lands.length !== LAND_COUNT) {
    return {
      kind: 'schemaMismatch',
      message: `world.lands must have exactly ${LAND_COUNT} entries, got ${lands.length}`,
      path: 'world.lands',
    };
  }
  for (let i = 0; i < lands.length; i++) {
    if (!isRecord(lands[i])) {
      return { kind: 'schemaMismatch', message: 'land entry is not an object', path: `world.lands.${i}` };
    }
  }
  for (const key of WORLD_NUMBERS) {
    if (!isFinite_(world[key])) {
      return {
        kind: 'corruptField',
        message: `world.${key} must be a finite number, got ${String(world[key])}`,
        path: `world.${key}`,
      };
    }
  }
  return null;
}

function validatePlayers(players: Record<string, unknown>): SerializeError | null {
  const seenNums = new Set<number>();
  for (const [id, raw] of Object.entries(players)) {
    const base = `players.${id}`;
    if (!isRecord(raw)) {
      return { kind: 'schemaMismatch', message: 'player entry is not an object', path: base };
    }
    const num = raw['num'];
    if (!isFinite_(num) || !Number.isInteger(num) || num < 1 || num > MAX_PLAYERS) {
      return {
        kind: 'corruptField',
        message: `player num must be an integer in 1..${MAX_PLAYERS}, got ${String(num)}`,
        path: `${base}.num`,
      };
    }
    if (seenNums.has(num)) {
      return {
        kind: 'corruptField',
        message: `duplicate player seat number ${num}; seats must be unique`,
        path: `${base}.num`,
      };
    }
    seenNums.add(num);

    for (const key of PLAYER_NUMBERS) {
      if (!isFinite_(raw[key])) {
        return {
          kind: 'corruptField',
          message: `${key} must be a finite number, got ${String(raw[key])}`,
          path: `${base}.${key}`,
        };
      }
    }

    const invErr = validateInventory(raw['inventory'], base);
    if (invErr !== null) return invErr;
  }
  return null;
}

function validateInventory(inventory: unknown, base: string): SerializeError | null {
  if (!Array.isArray(inventory)) {
    return { kind: 'schemaMismatch', message: 'inventory is missing or not an array', path: `${base}.inventory` };
  }
  for (let i = 0; i < inventory.length; i++) {
    const slot: unknown = inventory[i];
    const path = `${base}.inventory.${i}`;
    if (slot === null) continue;
    if (!isRecord(slot)) {
      return {
        kind: 'schemaMismatch',
        message: `inventory slot must be null or { item, n }, got ${typeof slot}`,
        path,
      };
    }
    if (typeof slot['item'] !== 'string' || slot['item'] === '') {
      return { kind: 'corruptField', message: 'inventory slot item must be a non-empty string', path: `${path}.item` };
    }
    const n = slot['n'];
    if (!isFinite_(n) || !Number.isInteger(n) || n <= 0) {
      return {
        kind: 'corruptField',
        message: `inventory slot count must be a positive integer, got ${String(n)}`,
        path: `${path}.n`,
      };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// JSON
// ---------------------------------------------------------------------------

/** Canonical (sorted-key) JSON, so two exports of equal state are byte-equal. */
export function serializeToJson(s: PersistentState): string {
  return canonicalJson(toSnapshot(s));
}

/**
 * Parse, migrate if the save predates this build, then validate.
 *
 * Migration runs before validation because an old save is legitimately the
 * wrong shape for the current validator; validation runs after because a buggy
 * migration must not be able to write a corrupt state into the game.
 */
export function deserializeFromJson(json: string): Result<PersistentState, SerializeError> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (e) {
    return fail('badJson', `Save file is not valid JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!isRecord(parsed)) return fail('schemaMismatch', 'Save root is not an object', '');

  const v = parsed['v'];
  if (!isFinite_(v) || !Number.isInteger(v)) {
    return fail('unknownVersion', `Save version is missing or not an integer: ${String(v)}`, 'v');
  }
  if (v < OLDEST_LOADABLE_VERSION || v > SAVE_VERSION) {
    return fail(
      'unknownVersion',
      v > SAVE_VERSION
        ? `This save is from a newer version of the game (save v${v}, this build reads up to v${SAVE_VERSION})`
        : `Unknown save version v${v}`,
      'v',
    );
  }

  let raw = parsed;
  if (needsMigration(v)) {
    const migrated = migrateSnapshot(raw, SAVE_VERSION);
    if (!migrated.ok) return fail('migrationFailed', migrated.error, 'v');
    raw = migrated.value;
  }
  return fromSnapshot(raw as unknown as Snapshot);
}

/** Compile-time note that the wire/save shape is JSON-safe. Do not remove. */
export type _SnapshotIsJson = AssertJson<Snapshot>;
