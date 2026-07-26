/**
 * World saves: atomic writes, rolling backups, and recovery on load.
 *
 * Save-file corruption was the single most-reported problem with the game this
 * one succeeds, so the design here is defensive to a degree that would be
 * over-engineering anywhere else in the codebase. Three guarantees:
 *
 *  1. A failed write never damages the save that already exists. Writes go to a
 *     staging key, are read back and checksum-verified, and only then replace the
 *     live key. The whole guarantee lives in the *ordering* of `save()`, which is
 *     documented step by step there.
 *  2. Rolling backups (`BALANCE.save.backupSlots`), so one bad world state — a
 *     NaN that slipped past validation into the previous save, say — cannot take
 *     every generation with it.
 *  3. `load()` recovers automatically from the newest backup that validates, and
 *     reports which one it used. Silent recovery is good; unexplained recovery is
 *     not, because a player who is quietly rolled back four minutes and not told
 *     will report it as data loss.
 *
 * There is no second serializer here. Everything goes through `toSnapshot` /
 * `fromSnapshot` in `src/state/serialize.ts`; this file is storage around that.
 */

import type { Result } from '../core/types';
import { Err, Ok } from '../core/types';
import { TICK_MS } from '../core/System';
import { BALANCE } from '../data/balance';
import type { PersistentState } from '../state/GameState';
import type { Snapshot, SerializeError } from '../state/serialize';
import { SAVE_VERSION, fromSnapshot, stateChecksum, toSnapshot } from '../state/serialize';
import type { Migration } from '../state/migrate';
import { MIGRATIONS, migrateSnapshot, needsMigration } from '../state/migrate';
import type { KvStore } from './idb';

export interface SaveMeta {
  room: string;
  tick: number;
  savedAt: number;
  version: number;
  checksum: string;
  playerCount: number;
  level: number;
}

export interface SaveSlot {
  meta: SaveMeta;
  snapshot: Snapshot;
}

/** Where a successfully loaded state actually came from. */
export type SaveSource = { kind: 'primary' } | { kind: 'backup'; index: number };

export interface LoadReport {
  source: SaveSource;
  meta: SaveMeta;
  /** Why the primary was rejected, when a backup had to be used. */
  primaryError?: SerializeError;
}

export interface NotFound {
  kind: 'notFound';
  message: string;
}

export type LoadError = SerializeError | NotFound;

export interface SaveStoreOpts {
  /** Injectable wall clock, so `savedAt` ordering is deterministic in tests. */
  now?: () => number;
  /** Injectable migration chain. Production passes none and gets `MIGRATIONS`. */
  migrations?: readonly Migration[];
}

// ---------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------

const PREFIX = 'save:';

/**
 * `#` separates the room from the slot discriminator, and the room is
 * percent-encoded so it can never contain one. Without that, a room literally
 * named `ABC#bak0` would address another room's backup.
 */
const primaryKey = (room: string): string => `${PREFIX}${encodeURIComponent(room)}`;
const stagingKey = (room: string): string => `${primaryKey(room)}#staging`;
const backupKey = (room: string, i: number): string => `${primaryKey(room)}#bak${i}`;

const PRIMARY_RE = /^save:([^#]+)$/;

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

export class SaveStore {
  private readonly kv: KvStore;
  private readonly now: () => number;
  private readonly migrations: readonly Migration[];

  constructor(kv: KvStore, opts: SaveStoreOpts = {}) {
    this.kv = kv;
    this.now = opts.now ?? ((): number => Date.now());
    this.migrations = opts.migrations ?? MIGRATIONS;
  }

  /**
   * Write `state` as the save for `room`.
   *
   * Step order, which IS the atomicity guarantee:
   *
   *   1. Serialize and checksum in memory. Nothing has been written yet, so a
   *      throw here leaves storage exactly as it was.
   *   2. `set(staging)`. The live key is untouched; a partial or aborted write
   *      damages only the staging key, which no reader ever consults.
   *   3. `get(staging)` and verify: the value must parse as a snapshot, pass
   *      `fromSnapshot`, and produce the same `stateChecksum` we computed in
   *      step 1. This is what catches a quota-truncated write and a storage layer
   *      that reported success without committing.
   *   4. Rotate: the current live save moves into backup slot 0, older backups
   *      shift down, anything past `backupSlots` is dropped. Done before the swap
   *      so the outgoing generation is preserved even if step 5 fails.
   *   5. `set(primary)` with the value read back in step 3 — the bytes that
   *      provably survived a round-trip, not the ones we hoped we wrote. If this
   *      fails, the primary key still holds the previous save AND that same save
   *      now sits in backup 0.
   *   6. `delete(staging)`. Best-effort: the save is already committed, so a
   *      failure here is a stray key, not data loss.
   */
  async save(room: string, state: PersistentState): Promise<Result<SaveMeta, string>> {
    let slot: SaveSlot;
    try {
      const snapshot = toSnapshot(state);
      slot = { meta: this.buildMeta(room, snapshot, stateChecksum(state)), snapshot };
    } catch (e) {
      return Err(`Could not serialize state for room ${room}: ${errText(e)}`);
    }

    const staging = stagingKey(room);
    try {
      await this.kv.set(staging, slot);
    } catch (e) {
      await this.tryDelete(staging);
      return Err(`Save staging write failed for room ${room}: ${errText(e)}`);
    }

    let verified: SaveSlot;
    try {
      const readBack = await this.kv.get<SaveSlot>(staging);
      const check = verifySlot(readBack, slot.meta.checksum);
      if (!check.ok) {
        await this.tryDelete(staging);
        return Err(`Save verification failed for room ${room}: ${check.error}`);
      }
      verified = check.value;
    } catch (e) {
      await this.tryDelete(staging);
      return Err(`Save read-back failed for room ${room}: ${errText(e)}`);
    }

    try {
      await this.rotateBackups(room);
      await this.kv.set(primaryKey(room), verified);
    } catch (e) {
      // The previous save is still under the primary key, and step 4 has put a
      // copy in backup 0. Nothing has been lost.
      await this.tryDelete(staging);
      return Err(`Save commit failed for room ${room}; the previous save is intact: ${errText(e)}`);
    }

    await this.tryDelete(staging);
    return Ok(verified.meta);
  }

  /**
   * Load the save for `room`, falling back through the backups.
   *
   * `load` discards the provenance; anything user-facing should call
   * `loadDetailed` and tell the player when a backup was used.
   */
  async load(room: string): Promise<Result<PersistentState, LoadError>> {
    const r = await this.loadDetailed(room);
    return r.ok ? Ok(r.value.state) : Err(r.error);
  }

  async loadDetailed(
    room: string,
  ): Promise<Result<{ state: PersistentState; report: LoadReport }, LoadError>> {
    const primary = await this.readSlot(primaryKey(room));
    if (primary.ok) {
      const decoded = this.decode(primary.value);
      if (decoded.ok) {
        return Ok({ state: decoded.value, report: { source: { kind: 'primary' }, meta: primary.value.meta } });
      }
      const recovered = await this.recover(room, decoded.error);
      if (recovered.ok) return recovered;
      // Report the primary's failure, not the last backup's: it is the one that
      // explains what happened to the save the player was actually playing.
      return Err(decoded.error);
    }

    const recovered = await this.recover(room, undefined);
    if (recovered.ok) return recovered;
    return Err({
      kind: 'notFound',
      message: `No save found for room ${room}`,
    });
  }

  /** Newest first. */
  async listSaves(): Promise<SaveMeta[]> {
    const keys = await this.kv.keys();
    const metas: SaveMeta[] = [];
    for (const key of keys) {
      if (!PRIMARY_RE.test(key)) continue;
      const slot = await this.readSlot(key);
      if (slot.ok) metas.push(slot.value.meta);
    }
    // Room is the tie-break so that two saves written in the same millisecond
    // still list in a stable order rather than whatever order the keys came back.
    metas.sort((a, b) => (b.savedAt - a.savedAt) || a.room.localeCompare(b.room));
    return metas;
  }

  async deleteSave(room: string): Promise<void> {
    await this.tryDelete(primaryKey(room));
    await this.tryDelete(stagingKey(room));
    for (let i = 0; i < BALANCE.save.backupSlots; i++) await this.tryDelete(backupKey(room, i));
  }

  async listBackups(room: string): Promise<SaveMeta[]> {
    const out: SaveMeta[] = [];
    for (let i = 0; i < BALANCE.save.backupSlots; i++) {
      const slot = await this.readSlot(backupKey(room, i));
      if (slot.ok) out.push(slot.value.meta);
    }
    return out;
  }

  /** Slot 0 is the most recent backup. */
  async loadBackup(room: string, index: number): Promise<Result<PersistentState, LoadError>> {
    if (!Number.isInteger(index) || index < 0 || index >= BALANCE.save.backupSlots) {
      return Err({ kind: 'notFound', message: `Backup slot ${index} is out of range` });
    }
    const slot = await this.readSlot(backupKey(room, index));
    if (!slot.ok) return Err({ kind: 'notFound', message: `No backup in slot ${index} for room ${room}` });
    return this.decode(slot.value);
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private buildMeta(room: string, snapshot: Snapshot, checksum: string): SaveMeta {
    let level = 0;
    for (const p of Object.values(snapshot.players)) {
      if (typeof p.level === 'number' && p.level > level) level = p.level;
    }
    return {
      room,
      tick: snapshot.tick,
      savedAt: this.now(),
      version: snapshot.v,
      checksum,
      playerCount: Object.keys(snapshot.players).length,
      level,
    };
  }

  /**
   * Shift backups down and move the live save into slot 0.
   *
   * Highest slot first, so each step overwrites a slot whose contents have
   * already been copied onward. Iterating the other way would smear one
   * generation across every slot.
   */
  private async rotateBackups(room: string): Promise<void> {
    const slots = BALANCE.save.backupSlots;
    if (slots <= 0) return;
    const current = await this.kv.get<SaveSlot>(primaryKey(room));
    // Nothing to rotate on the very first save of a room; skipping keeps the
    // backup slots free of placeholder entries.
    if (current === undefined) return;

    for (let i = slots - 1; i >= 1; i--) {
      const older = await this.kv.get<SaveSlot>(backupKey(room, i - 1));
      if (older === undefined) await this.tryDelete(backupKey(room, i));
      else await this.kv.set(backupKey(room, i), older);
    }
    await this.kv.set(backupKey(room, 0), current);
  }

  private async recover(
    room: string,
    primaryError: SerializeError | undefined,
  ): Promise<Result<{ state: PersistentState; report: LoadReport }, LoadError>> {
    for (let i = 0; i < BALANCE.save.backupSlots; i++) {
      const slot = await this.readSlot(backupKey(room, i));
      if (!slot.ok) continue;
      const decoded = this.decode(slot.value);
      if (!decoded.ok) continue;
      const report: LoadReport =
        primaryError === undefined
          ? { source: { kind: 'backup', index: i }, meta: slot.value.meta }
          : { source: { kind: 'backup', index: i }, meta: slot.value.meta, primaryError };
      console.warn(
        `[persist] room ${room}: primary save unusable (${primaryError?.message ?? 'missing'}); ` +
          `recovered from backup ${i}`,
      );
      return Ok({ state: decoded.value, report });
    }
    return Err(
      primaryError ?? { kind: 'notFound', message: `No usable backup for room ${room}` },
    );
  }

  /** Read a slot and confirm it is shaped like one. Never throws. */
  private async readSlot(key: string): Promise<Result<SaveSlot, 'missing'>> {
    let raw: unknown;
    try {
      raw = await this.kv.get<unknown>(key);
    } catch {
      return Err('missing');
    }
    return isSlot(raw) ? Ok(raw) : Err('missing');
  }

  /**
   * Migrate if the stored save predates this build, then validate.
   *
   * Migration first because an old save is legitimately the wrong shape for the
   * current validator; validation after because a buggy migration must not be
   * able to hand the game a corrupt state.
   */
  private decode(slot: SaveSlot): Result<PersistentState, SerializeError> {
    const snap = slot.snapshot as unknown as Record<string, unknown>;
    const v = snap['v'];
    if (typeof v !== 'number' || !Number.isInteger(v)) {
      return Err({ kind: 'unknownVersion', message: `Save version is missing or not an integer: ${String(v)}`, path: 'v' });
    }
    if (v > SAVE_VERSION) {
      return Err({
        kind: 'unknownVersion',
        message: `This save is from a newer version of the game (save v${v}, this build reads up to v${SAVE_VERSION})`,
        path: 'v',
      });
    }
    if (needsMigration(v)) {
      const migrated = migrateSnapshot(snap, SAVE_VERSION, this.migrations);
      if (!migrated.ok) return Err({ kind: 'migrationFailed', message: migrated.error, path: 'v' });
      return fromSnapshot(migrated.value as unknown as Snapshot);
    }
    return fromSnapshot(slot.snapshot);
  }

  private async tryDelete(key: string): Promise<void> {
    try {
      await this.kv.delete(key);
    } catch (e) {
      // A stray key is not worth failing a committed save over.
      console.warn(`[persist] could not delete ${key}: ${errText(e)}`);
    }
  }
}

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function isSlot(v: unknown): v is SaveSlot {
  if (!isRecord(v)) return false;
  return isRecord(v['meta']) && isRecord(v['snapshot']);
}

/**
 * Confirm a staged slot round-tripped intact.
 *
 * Both halves matter: `fromSnapshot` proves the bytes are a loadable save, and
 * the checksum proves they are *this* save rather than a stale value left in the
 * staging key by an earlier failed attempt.
 */
function verifySlot(raw: unknown, expected: string): Result<SaveSlot, string> {
  if (!isSlot(raw)) return Err('staged value read back as the wrong shape');
  const restored = fromSnapshot(raw.snapshot);
  if (!restored.ok) return Err(`staged value does not validate: ${restored.error.message}`);
  const actual = stateChecksum(restored.value);
  if (actual !== expected) return Err(`checksum mismatch (expected ${expected}, read ${actual})`);
  return Ok(raw);
}

// ---------------------------------------------------------------------------
// Autosave
// ---------------------------------------------------------------------------

/** Opaque timer handle, so a test can hand in something that is not a Timeout. */
export type TimerHandle = unknown;

export interface AutosaverOpts {
  /** Debounce window in ms. Defaults to `BALANCE.save.autosaveTicks` of ticks. */
  delayMs?: number;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => TimerHandle;
  clearTimer?: (h: TimerHandle) => void;
  onError?: (message: string) => void;
  onSaved?: (meta: SaveMeta) => void;
}

export interface Autosaver {
  requestSave(): void;
  flush(): Promise<void>;
  dispose(): void;
}

/** Autosave debounce in wall-clock ms, derived from the balance table. */
export const AUTOSAVE_DELAY_MS = BALANCE.save.autosaveTicks * TICK_MS;

/**
 * Debounced autosave.
 *
 * The debounce is leading-scheduled, not resetting: the first request starts the
 * clock and every request inside the window rides that same timer. A resetting
 * debounce would starve saves during continuous play, which is precisely when a
 * save matters — twenty minutes of uninterrupted building would produce zero
 * writes.
 *
 * Writes are serialized and coalesced. If a save is already in flight, at most
 * one follow-up is queued no matter how many requests arrive, because the
 * follow-up re-reads `getState()` and therefore already covers every request
 * that came in while waiting. Overlapping writes would race the staging key
 * against each other and defeat the atomicity protocol above.
 *
 * Clock and timer are injected so this is testable without fake timers.
 */
export function createAutosaver(
  store: SaveStore,
  getState: () => PersistentState,
  room: string,
  opts: AutosaverOpts = {},
): Autosaver {
  const delayMs = opts.delayMs ?? AUTOSAVE_DELAY_MS;
  const now = opts.now ?? ((): number => Date.now());
  const setTimer = opts.setTimer ?? ((fn, ms): TimerHandle => setTimeout(fn, ms));
  const clearTimer =
    opts.clearTimer ?? ((h): void => clearTimeout(h as ReturnType<typeof setTimeout>));

  let timer: TimerHandle = null;
  let inFlight: Promise<void> | null = null;
  let queued = false;
  let disposed = false;
  /** Wall-clock ms of the last completed write; -Infinity until the first one. */
  let lastWriteAt = Number.NEGATIVE_INFINITY;

  const cancelTimer = (): void => {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
  };

  const writeOnce = async (): Promise<void> => {
    const r = await store.save(room, getState());
    lastWriteAt = now();
    if (r.ok) opts.onSaved?.(r.value);
    else if (opts.onError !== undefined) opts.onError(r.error);
    else console.warn(`[persist] autosave failed: ${r.error}`);
  };

  const kick = (): Promise<void> => {
    if (disposed) return Promise.resolve();
    if (inFlight !== null) {
      queued = true;
      return inFlight;
    }
    const run = async (): Promise<void> => {
      try {
        await writeOnce();
        while (queued && !disposed) {
          queued = false;
          await writeOnce();
        }
      } finally {
        inFlight = null;
      }
    };
    const p = run();
    inFlight = p;
    return p;
  };

  return {
    requestSave(): void {
      if (disposed || timer !== null) return;
      // The window is measured from the last completed write, not from this
      // request, so the first request after an idle stretch is written promptly
      // while back-to-back bursts stay `delayMs` apart. Either way the timer is
      // set exactly once per window, which is what collapses a burst.
      const wait = Math.max(0, Math.min(delayMs, lastWriteAt + delayMs - now()));
      timer = setTimer(() => {
        timer = null;
        void kick();
      }, wait);
    },
    async flush(): Promise<void> {
      if (disposed) return;
      cancelTimer();
      await kick();
      // A request that arrived during the write leaves `queued` set; the chain
      // in `kick` drains it, and awaiting `inFlight` again picks up that drain.
      while (inFlight !== null) await inFlight;
    },
    dispose(): void {
      disposed = true;
      queued = false;
      cancelTimer();
    },
  };
}
