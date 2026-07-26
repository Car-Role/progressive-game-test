import { beforeEach, describe, expect, it, vi } from 'vitest';
import { asPlayerId, asPlayerNum, asTick } from '../core/types';
import type { PersistentState } from '../state/GameState';
import { createPersistent, createPlayer } from '../state/createState';
import type { Snapshot } from '../state/serialize';
import { SAVE_VERSION, stateChecksum, toSnapshot } from '../state/serialize';
import type { Migration } from '../state/migrate';
import { BALANCE } from '../data/balance';
import type { KvStore } from './idb';
import { memoryStore } from './idb';
import type { SaveMeta, SaveSlot, TimerHandle } from './saves';
import { AUTOSAVE_DELAY_MS, SaveStore, createAutosaver } from './saves';
import { downloadSave, exportSaveToBlob, importSaveFromText } from './exportImport';

const SLOTS = BALANCE.save.backupSlots;

// ---------------------------------------------------------------------------
// Fixtures — local by design; src/test/fixtures/ is owned by another agent.
// ---------------------------------------------------------------------------

/** A valid, loadable state whose contents vary with `tag` so saves are distinct. */
function buildState(tag: number, players = 1): PersistentState {
  const s = createPersistent(1000 + tag, `Host ${tag}`);
  s.world.tick = asTick(tag * 10);
  s.world.dayCount = tag + 1;
  const p1 = s.players['p1'];
  if (p1 === undefined) throw new Error('fixture missing p1');
  p1.coins = tag * 100;
  p1.level = 5 + tag;
  for (let n = 2; n <= players; n++) {
    const id = asPlayerId(`p${n}`);
    s.players[id] = createPlayer({ id, num: asPlayerNum(n), name: `Peer ${n}` });
  }
  return s;
}

/** Key scheme mirrored from saves.ts, so tests can reach behind the API. */
const pkey = (room: string): string => `save:${encodeURIComponent(room)}`;
const bkey = (room: string, i: number): string => `${pkey(room)}#bak${i}`;
const skey = (room: string): string => `${pkey(room)}#staging`;

function metaFor(room: string, snapshot: Snapshot, state: PersistentState): SaveMeta {
  return {
    room,
    tick: snapshot.tick,
    savedAt: 1,
    version: snapshot.v,
    checksum: stateChecksum(state),
    playerCount: Object.keys(snapshot.players).length,
    level: 1,
  };
}

function slotFor(room: string, state: PersistentState, v = SAVE_VERSION): SaveSlot {
  const snapshot = toSnapshot(state);
  snapshot.v = v;
  return { meta: metaFor(room, snapshot, state), snapshot };
}

/** A slot whose snapshot is structurally a snapshot but fails validation. */
function corruptSlot(room: string): SaveSlot {
  const state = buildState(1);
  const slot = slotFor(room, state);
  slot.snapshot.world.lands = [];
  return slot;
}

/** Wrap a store, diverting `set`/`get` for one key pattern. */
interface Hooks {
  onSet?: (key: string, value: unknown) => unknown;
  onGet?: (key: string, value: unknown) => unknown;
}
function hookedStore(inner: KvStore, hooks: Hooks): KvStore {
  return {
    async get<T>(key: string): Promise<T | undefined> {
      const raw = await inner.get<unknown>(key);
      const mapped = hooks.onGet === undefined ? raw : hooks.onGet(key, raw);
      return mapped as T | undefined;
    },
    set<T>(key: string, value: T): Promise<void> {
      const mapped = hooks.onSet === undefined ? value : hooks.onSet(key, value);
      return inner.set(key, mapped);
    },
    delete: (key: string): Promise<void> => inner.delete(key),
    keys: (): Promise<string[]> => inner.keys(),
    clear: (): Promise<void> => inner.clear(),
    close: (): void => inner.close(),
  };
}

/** A monotonic clock, so `savedAt` ordering is exact rather than racy. */
function fakeClock(start = 1_000): { now: () => number; advance: (ms: number) => void } {
  let t = start;
  return {
    now: (): number => t,
    advance: (ms: number): void => {
      t += ms;
    },
  };
}

beforeEach(() => {
  // Recovery and best-effort deletes warn by design; keep the output readable.
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  return () => {
    warn.mockRestore();
  };
});

// ---------------------------------------------------------------------------

describe('SaveStore round-trip', () => {
  it('saves and loads a state unchanged', async () => {
    const store = new SaveStore(memoryStore());
    const state = buildState(3, 4);
    const saved = await store.save('ROOM', state);
    expect(saved.ok).toBe(true);

    const loaded = await store.load('ROOM');
    if (!loaded.ok) throw new Error(JSON.stringify(loaded.error));
    expect(loaded.value).toEqual(state);
  });

  it('returns meta describing the save', async () => {
    const clock = fakeClock(5_000);
    const store = new SaveStore(memoryStore(), { now: clock.now });
    const state = buildState(4, 3);
    const saved = await store.save('ROOM', state);
    if (!saved.ok) throw new Error(saved.error);
    expect(saved.value).toEqual({
      room: 'ROOM',
      tick: state.world.tick,
      savedAt: 5_000,
      version: SAVE_VERSION,
      checksum: stateChecksum(state),
      playerCount: 3,
      level: 9,
    });
  });

  it('reports the primary as the source on a healthy load', async () => {
    const store = new SaveStore(memoryStore());
    await store.save('ROOM', buildState(1));
    const r = await store.loadDetailed('ROOM');
    if (!r.ok) throw new Error(JSON.stringify(r.error));
    expect(r.value.report.source).toEqual({ kind: 'primary' });
    expect(r.value.report.primaryError).toBeUndefined();
  });

  it('reports notFound for a room that was never saved', async () => {
    const store = new SaveStore(memoryStore());
    const r = await store.load('NOPE');
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.kind).toBe('notFound');
    expect(r.error.message).toContain('NOPE');
  });

  it('leaves no staging key behind after a successful save', async () => {
    const kv = memoryStore();
    const store = new SaveStore(kv);
    await store.save('ROOM', buildState(1));
    expect(await kv.get(skey('ROOM'))).toBeUndefined();
  });

  it('a second save replaces the loadable state', async () => {
    const store = new SaveStore(memoryStore());
    await store.save('ROOM', buildState(1));
    await store.save('ROOM', buildState(2));
    const r = await store.load('ROOM');
    if (!r.ok) throw new Error('expected a load');
    expect(r.value.world.dayCount).toBe(3);
  });

  it('does not alias the caller state: mutating after save does not change the save', async () => {
    const store = new SaveStore(memoryStore());
    const state = buildState(1);
    await store.save('ROOM', state);
    state.world.dayCount = 999;
    const r = await store.load('ROOM');
    if (!r.ok) throw new Error('expected a load');
    expect(r.value.world.dayCount).toBe(2);
  });
});

describe('listSaves', () => {
  it('is empty for a fresh store', async () => {
    expect(await new SaveStore(memoryStore()).listSaves()).toEqual([]);
  });

  it('lists newest first', async () => {
    const clock = fakeClock();
    const store = new SaveStore(memoryStore(), { now: clock.now });
    await store.save('AAA', buildState(1));
    clock.advance(100);
    await store.save('BBB', buildState(2));
    clock.advance(100);
    await store.save('CCC', buildState(3));
    expect((await store.listSaves()).map((m) => m.room)).toEqual(['CCC', 'BBB', 'AAA']);
  });

  it('breaks ties on room so the order is stable', async () => {
    const store = new SaveStore(memoryStore(), { now: () => 42 });
    await store.save('ZED', buildState(1));
    await store.save('ACE', buildState(2));
    expect((await store.listSaves()).map((m) => m.room)).toEqual(['ACE', 'ZED']);
  });

  it('ignores backup and staging keys', async () => {
    const kv = memoryStore();
    const store = new SaveStore(kv);
    await store.save('ROOM', buildState(1));
    await store.save('ROOM', buildState(2));
    await kv.set(skey('ROOM'), slotFor('ROOM', buildState(9)));
    expect(await store.listSaves()).toHaveLength(1);
  });

  it('keeps rooms isolated', async () => {
    const store = new SaveStore(memoryStore());
    await store.save('ONE', buildState(1));
    await store.save('TWO', buildState(7));
    const a = await store.load('ONE');
    const b = await store.load('TWO');
    if (!a.ok || !b.ok) throw new Error('expected both loads');
    expect(a.value.world.dayCount).toBe(2);
    expect(b.value.world.dayCount).toBe(8);
  });

  it('deleteSave removes the primary and every backup of that room only', async () => {
    const kv = memoryStore();
    const store = new SaveStore(kv);
    for (let i = 1; i <= SLOTS + 1; i++) await store.save('GONE', buildState(i));
    await store.save('KEEP', buildState(1));

    await store.deleteSave('GONE');
    expect((await store.listSaves()).map((m) => m.room)).toEqual(['KEEP']);
    expect(await store.listBackups('GONE')).toEqual([]);
    const remaining = (await kv.keys()).filter((k) => k.includes('GONE'));
    expect(remaining).toEqual([]);
    expect((await store.load('KEEP')).ok).toBe(true);
  });
});

describe('backup rotation', () => {
  it('creates no backup for the first save of a room', async () => {
    const store = new SaveStore(memoryStore());
    await store.save('ROOM', buildState(1));
    expect(await store.listBackups('ROOM')).toEqual([]);
  });

  it('moves the previous generation into slot 0', async () => {
    const store = new SaveStore(memoryStore());
    await store.save('ROOM', buildState(1));
    await store.save('ROOM', buildState(2));
    const b0 = await store.loadBackup('ROOM', 0);
    if (!b0.ok) throw new Error('expected backup 0');
    expect(b0.value.world.dayCount).toBe(2);
  });

  it(`keeps exactly ${SLOTS} generations in order across ${SLOTS + 2} saves`, async () => {
    const clock = fakeClock();
    const store = new SaveStore(memoryStore(), { now: clock.now });
    const total = SLOTS + 2;
    for (let i = 1; i <= total; i++) {
      await store.save('ROOM', buildState(i));
      clock.advance(1_000);
    }

    // The primary holds generation `total`; slot 0 holds total-1, slot 1 holds
    // total-2, and so on. buildState(i).world.dayCount === i + 1.
    const primary = await store.load('ROOM');
    if (!primary.ok) throw new Error('expected a primary');
    expect(primary.value.world.dayCount).toBe(total + 1);

    const backups = await store.listBackups('ROOM');
    expect(backups).toHaveLength(SLOTS);
    for (let i = 0; i < SLOTS; i++) {
      const b = await store.loadBackup('ROOM', i);
      if (!b.ok) throw new Error(`expected backup ${i}`);
      expect(b.value.world.dayCount).toBe(total - i);
    }
  });

  it('lists backup metas newest first and never more than the slot count', async () => {
    const clock = fakeClock();
    const store = new SaveStore(memoryStore(), { now: clock.now });
    for (let i = 1; i <= SLOTS + 4; i++) {
      await store.save('ROOM', buildState(i));
      clock.advance(500);
    }
    const metas = await store.listBackups('ROOM');
    expect(metas).toHaveLength(SLOTS);
    for (let i = 1; i < metas.length; i++) {
      const prev = metas[i - 1];
      const cur = metas[i];
      if (prev === undefined || cur === undefined) throw new Error('missing meta');
      expect(prev.savedAt).toBeGreaterThan(cur.savedAt);
    }
  });

  it('rejects an out-of-range backup index', async () => {
    const store = new SaveStore(memoryStore());
    await store.save('ROOM', buildState(1));
    for (const i of [-1, SLOTS, 1.5]) {
      const r = await store.loadBackup('ROOM', i);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.kind).toBe('notFound');
    }
  });

  it('reports notFound for an empty backup slot', async () => {
    const store = new SaveStore(memoryStore());
    await store.save('ROOM', buildState(1));
    const r = await store.loadBackup('ROOM', SLOTS - 1);
    expect(r.ok).toBe(false);
  });
});

describe('atomic write', () => {
  it('leaves the previous save intact when the final swap throws', async () => {
    const inner = memoryStore();
    const store = new SaveStore(inner);
    const good = buildState(1);
    await store.save('ROOM', good);

    // `set` throws synchronously on the final swap only.
    const kv = hookedStore(inner, {
      onSet: (key, value) => {
        if (key === pkey('ROOM')) throw new Error('disk full');
        return value;
      },
    });
    const r = await new SaveStore(kv).save('ROOM', buildState(2));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('previous save is intact');

    const loaded = await new SaveStore(inner).load('ROOM');
    if (!loaded.ok) throw new Error('the previous save must still load');
    expect(loaded.value).toEqual(good);
  });

  it('preserves the outgoing generation in backup 0 even when the swap fails', async () => {
    const inner = memoryStore();
    await new SaveStore(inner).save('ROOM', buildState(1));
    // A rejected promise rather than a synchronous throw: both must be handled.
    const store = new SaveStore({
      get: <T,>(key: string): Promise<T | undefined> => inner.get<T>(key),
      set: (key: string, value: unknown): Promise<void> =>
        key === pkey('ROOM') ? Promise.reject(new Error('quota exceeded')) : inner.set(key, value),
      delete: (key: string): Promise<void> => inner.delete(key),
      keys: (): Promise<string[]> => inner.keys(),
      clear: (): Promise<void> => inner.clear(),
      close: (): void => inner.close(),
    });
    expect((await store.save('ROOM', buildState(2))).ok).toBe(false);
    const b0 = await new SaveStore(inner).loadBackup('ROOM', 0);
    if (!b0.ok) throw new Error('expected the outgoing generation in backup 0');
    expect(b0.value.world.dayCount).toBe(2);
  });

  it('leaves the previous save intact when the staging write fails', async () => {
    const inner = memoryStore();
    await new SaveStore(inner).save('ROOM', buildState(1));
    const store = new SaveStore(
      hookedStore(inner, {
        onSet: (key, value) => {
          if (key === skey('ROOM')) throw new Error('staging failed');
          return value;
        },
      }),
    );
    const r = await store.save('ROOM', buildState(2));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('staging');
    const loaded = await new SaveStore(inner).load('ROOM');
    if (!loaded.ok) throw new Error('expected the previous save');
    expect(loaded.value.world.dayCount).toBe(2);
    expect(await inner.get(skey('ROOM'))).toBeUndefined();
  });

  it('detects a staged write that came back with different contents', async () => {
    const inner = memoryStore();
    await new SaveStore(inner).save('ROOM', buildState(1));
    const store = new SaveStore(
      hookedStore(inner, {
        onSet: (key, value) => {
          if (key !== skey('ROOM')) return value;
          const slot = value as SaveSlot;
          // Simulate a truncated/garbled write that is still shaped like a slot.
          slot.snapshot.world.dayCount = 12_345;
          return slot;
        },
      }),
    );
    const r = await store.save('ROOM', buildState(2));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('checksum mismatch');
    const loaded = await new SaveStore(inner).load('ROOM');
    if (!loaded.ok) throw new Error('expected the previous save');
    expect(loaded.value.world.dayCount).toBe(2);
  });

  it('detects a staged write that no longer validates', async () => {
    const inner = memoryStore();
    await new SaveStore(inner).save('ROOM', buildState(1));
    const store = new SaveStore(
      hookedStore(inner, {
        onGet: (key, value) => {
          if (key !== skey('ROOM') || value === undefined) return value;
          const slot = value as SaveSlot;
          slot.snapshot.world.lands = [];
          return slot;
        },
      }),
    );
    const r = await store.save('ROOM', buildState(2));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('does not validate');
  });

  it('fails cleanly when the staged value vanishes before read-back', async () => {
    const inner = memoryStore();
    const store = new SaveStore(hookedStore(inner, { onGet: (key, value) => (key === skey('ROOM') ? undefined : value) }));
    const r = await store.save('ROOM', buildState(1));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('wrong shape');
    expect(await inner.get(pkey('ROOM'))).toBeUndefined();
  });
});

describe('corruption recovery', () => {
  it('recovers from backup 0 when the primary is garbage, and says so', async () => {
    const kv = memoryStore();
    const store = new SaveStore(kv);
    await store.save('ROOM', buildState(1));
    await store.save('ROOM', buildState(2));
    await kv.set(pkey('ROOM'), corruptSlot('ROOM'));

    const r = await store.loadDetailed('ROOM');
    if (!r.ok) throw new Error(JSON.stringify(r.error));
    expect(r.value.report.source).toEqual({ kind: 'backup', index: 0 });
    expect(r.value.report.primaryError?.kind).toBe('schemaMismatch');
    expect(r.value.state.world.dayCount).toBe(2);
  });

  it('recovers when the primary is not even a save slot', async () => {
    const kv = memoryStore();
    const store = new SaveStore(kv);
    await store.save('ROOM', buildState(1));
    await store.save('ROOM', buildState(2));
    await kv.set(pkey('ROOM'), 'not a save at all');

    const r = await store.loadDetailed('ROOM');
    if (!r.ok) throw new Error('expected recovery');
    expect(r.value.report.source).toEqual({ kind: 'backup', index: 0 });
    expect(r.value.state.world.dayCount).toBe(2);
  });

  it('walks past a corrupt backup to the next healthy one', async () => {
    const kv = memoryStore();
    const store = new SaveStore(kv);
    for (let i = 1; i <= 3; i++) await store.save('ROOM', buildState(i));
    await kv.set(pkey('ROOM'), corruptSlot('ROOM'));
    await kv.set(bkey('ROOM', 0), corruptSlot('ROOM'));

    const r = await store.loadDetailed('ROOM');
    if (!r.ok) throw new Error('expected recovery');
    expect(r.value.report.source).toEqual({ kind: 'backup', index: 1 });
    expect(r.value.state.world.dayCount).toBe(2);
  });

  it('recovers when the primary key is missing entirely', async () => {
    const kv = memoryStore();
    const store = new SaveStore(kv);
    await store.save('ROOM', buildState(1));
    await store.save('ROOM', buildState(2));
    await kv.delete(pkey('ROOM'));

    const r = await store.loadDetailed('ROOM');
    if (!r.ok) throw new Error('expected recovery');
    expect(r.value.report.source).toEqual({ kind: 'backup', index: 0 });
    expect(r.value.report.primaryError).toBeUndefined();
  });

  it('reports the primary failure when every generation is corrupt', async () => {
    const kv = memoryStore();
    const store = new SaveStore(kv);
    for (let i = 1; i <= SLOTS + 1; i++) await store.save('ROOM', buildState(i));
    await kv.set(pkey('ROOM'), corruptSlot('ROOM'));
    for (let i = 0; i < SLOTS; i++) await kv.set(bkey('ROOM', i), corruptSlot('ROOM'));

    const r = await store.load('ROOM');
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.kind).toBe('schemaMismatch');
    expect(r.error.message).toContain('lands');
  });

  it('carries the recovered generation metadata so the UI can date it', async () => {
    const clock = fakeClock(10_000);
    const kv = memoryStore();
    const store = new SaveStore(kv, { now: clock.now });
    await store.save('ROOM', buildState(1));
    clock.advance(240_000);
    await store.save('ROOM', buildState(2));
    await kv.set(pkey('ROOM'), corruptSlot('ROOM'));

    const r = await store.loadDetailed('ROOM');
    if (!r.ok) throw new Error('expected recovery');
    expect(r.value.report.meta.savedAt).toBe(10_000);
    expect(r.value.report.meta.room).toBe('ROOM');
  });
});

describe('migration on load', () => {
  it('runs the chain when the stored save predates this build', async () => {
    const kv = memoryStore();
    let calls = 0;
    const chain: readonly Migration[] = [
      {
        from: 0,
        to: 1,
        up: (s): Record<string, unknown> => {
          calls++;
          const world = { ...(s['world'] as Record<string, unknown>), dayCount: 77 };
          return { ...s, world };
        },
      },
    ];
    const store = new SaveStore(kv, { migrations: chain });
    await kv.set(pkey('OLD'), slotFor('OLD', buildState(1), 0));

    const r = await store.load('OLD');
    if (!r.ok) throw new Error(JSON.stringify(r.error));
    expect(calls).toBe(1);
    expect(r.value.world.dayCount).toBe(77);
  });

  it('does not run the chain for a current-version save', async () => {
    let calls = 0;
    const chain: readonly Migration[] = [
      {
        from: 0,
        to: 1,
        up: (s): Record<string, unknown> => {
          calls++;
          return s;
        },
      },
    ];
    const store = new SaveStore(memoryStore(), { migrations: chain });
    await store.save('ROOM', buildState(1));
    expect((await store.load('ROOM')).ok).toBe(true);
    expect(calls).toBe(0);
  });

  it('reports migrationFailed when the chain has no path', async () => {
    const kv = memoryStore();
    const store = new SaveStore(kv, { migrations: [] });
    await kv.set(pkey('OLD'), slotFor('OLD', buildState(1), 0));
    const r = await store.load('OLD');
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.kind).toBe('migrationFailed');
  });

  it('refuses a save from a newer build with a distinguishable message', async () => {
    const kv = memoryStore();
    const store = new SaveStore(kv);
    await kv.set(pkey('FUTURE'), slotFor('FUTURE', buildState(1), SAVE_VERSION + 5));
    const r = await store.load('FUTURE');
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.kind).toBe('unknownVersion');
    expect(r.error.message).toContain('newer version');
  });
});

// ---------------------------------------------------------------------------
// Autosaver
// ---------------------------------------------------------------------------

/** Counts writes and can hold one in flight. */
class CountingStore extends SaveStore {
  calls = 0;
  gate: Promise<void> | null = null;

  override async save(room: string, state: PersistentState): ReturnType<SaveStore['save']> {
    this.calls++;
    if (this.gate !== null) await this.gate;
    return super.save(room, state);
  }
}

function fakeTimer(): {
  setTimer: (fn: () => void, ms: number) => TimerHandle;
  clearTimer: (h: TimerHandle) => void;
  fire: () => void;
  pending: () => boolean;
  cleared: () => number;
  lastDelay: () => number;
} {
  let fn: (() => void) | null = null;
  let delay = -1;
  let cleared = 0;
  return {
    setTimer: (f, ms): TimerHandle => {
      fn = f;
      delay = ms;
      return 'handle';
    },
    clearTimer: (): void => {
      fn = null;
      cleared++;
    },
    fire: (): void => {
      const f = fn;
      fn = null;
      f?.();
    },
    pending: (): boolean => fn !== null,
    cleared: (): number => cleared,
    lastDelay: (): number => delay,
  };
}

/** Drain the microtask queue by crossing a macrotask boundary. */
const settle = (): Promise<void> => new Promise<void>((r) => setTimeout(r, 0));

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('createAutosaver', () => {
  it('coalesces a burst of requests into a single write', async () => {
    const store = new CountingStore(memoryStore());
    const timer = fakeTimer();
    const saver = createAutosaver(store, () => buildState(1), 'ROOM', {
      now: () => 0,
      setTimer: timer.setTimer,
      clearTimer: timer.clearTimer,
    });

    for (let i = 0; i < 10; i++) saver.requestSave();
    expect(store.calls).toBe(0);
    timer.fire();
    await settle();
    expect(store.calls).toBe(1);
    saver.dispose();
  });

  it('spaces writes by the balance-derived window, measured from the last write', async () => {
    const store = new CountingStore(memoryStore());
    const timer = fakeTimer();
    let clock = 1_000_000;
    const saver = createAutosaver(store, () => buildState(1), 'ROOM', {
      now: () => clock,
      setTimer: timer.setTimer,
      clearTimer: timer.clearTimer,
    });

    // Nothing has been written yet, so the first request is written promptly.
    saver.requestSave();
    expect(timer.lastDelay()).toBe(0);
    timer.fire();
    await settle();
    expect(store.calls).toBe(1);

    // A request 1s after that write waits out the rest of the window.
    clock += 1_000;
    saver.requestSave();
    expect(timer.lastDelay()).toBe(AUTOSAVE_DELAY_MS - 1_000);
    expect(AUTOSAVE_DELAY_MS).toBe(BALANCE.save.autosaveTicks * 50);
    saver.dispose();
  });

  it('flush writes immediately without waiting for the timer', async () => {
    const store = new CountingStore(memoryStore());
    const timer = fakeTimer();
    const saver = createAutosaver(store, () => buildState(2), 'ROOM', {
      setTimer: timer.setTimer,
      clearTimer: timer.clearTimer,
    });
    saver.requestSave();
    await saver.flush();
    expect(store.calls).toBe(1);
    expect(timer.pending()).toBe(false);
    const r = await store.load('ROOM');
    if (!r.ok) throw new Error('flush must have written');
    expect(r.value.world.dayCount).toBe(3);
    saver.dispose();
  });

  it('flush writes even with nothing pending', async () => {
    const store = new CountingStore(memoryStore());
    const saver = createAutosaver(store, () => buildState(1), 'ROOM', { setTimer: fakeTimer().setTimer });
    await saver.flush();
    expect(store.calls).toBe(1);
    saver.dispose();
  });

  it('queues exactly one follow-up while a save is in flight', async () => {
    const store = new CountingStore(memoryStore());
    const gate = deferred();
    store.gate = gate.promise;
    const timer = fakeTimer();
    const saver = createAutosaver(store, () => buildState(1), 'ROOM', {
      now: () => 0,
      setTimer: timer.setTimer,
      clearTimer: timer.clearTimer,
    });

    const first = saver.flush();
    await settle();
    expect(store.calls).toBe(1);

    // Five more requests arrive while the first write is stuck.
    for (let i = 0; i < 5; i++) {
      saver.requestSave();
      timer.fire();
    }
    await settle();
    expect(store.calls).toBe(1);

    store.gate = null;
    gate.resolve();
    await first;
    await settle();
    expect(store.calls).toBe(2);
    saver.dispose();
  });

  it('does not start a second write concurrently', async () => {
    const store = new CountingStore(memoryStore());
    const gate = deferred();
    store.gate = gate.promise;
    const saver = createAutosaver(store, () => buildState(1), 'ROOM', { setTimer: fakeTimer().setTimer });

    const a = saver.flush();
    await settle();
    const b = saver.flush();
    await settle();
    expect(store.calls).toBe(1);
    store.gate = null;
    gate.resolve();
    await Promise.all([a, b]);
    await settle();
    expect(store.calls).toBe(2);
    saver.dispose();
  });

  it('dispose cancels pending work and ignores later requests', async () => {
    const store = new CountingStore(memoryStore());
    const timer = fakeTimer();
    const saver = createAutosaver(store, () => buildState(1), 'ROOM', {
      setTimer: timer.setTimer,
      clearTimer: timer.clearTimer,
    });
    saver.requestSave();
    saver.dispose();
    expect(timer.cleared()).toBe(1);
    expect(timer.pending()).toBe(false);

    saver.requestSave();
    await saver.flush();
    await settle();
    expect(store.calls).toBe(0);
  });

  it('reports a failed write through onError rather than throwing', async () => {
    const inner = memoryStore();
    const kv = hookedStore(inner, {
      onSet: (key, value) => {
        if (key === skey('ROOM')) throw new Error('nope');
        return value;
      },
    });
    const errors: string[] = [];
    const saver = createAutosaver(new SaveStore(kv), () => buildState(1), 'ROOM', {
      setTimer: fakeTimer().setTimer,
      onError: (m) => errors.push(m),
    });
    await saver.flush();
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('staging');
    saver.dispose();
  });

  it('a write requested during a write sees the newer state', async () => {
    const store = new CountingStore(memoryStore());
    const gate = deferred();
    store.gate = gate.promise;
    let tag = 1;
    const timer = fakeTimer();
    const saver = createAutosaver(store, () => buildState(tag), 'ROOM', {
      now: () => 0,
      setTimer: timer.setTimer,
      clearTimer: timer.clearTimer,
    });

    const first = saver.flush();
    await settle();
    tag = 5;
    saver.requestSave();
    timer.fire();
    store.gate = null;
    gate.resolve();
    await first;
    await settle();

    const r = await store.load('ROOM');
    if (!r.ok) throw new Error('expected a save');
    expect(r.value.world.dayCount).toBe(6);
  });
});

// ---------------------------------------------------------------------------
// Export / import
//
// `exportImport.ts` owns no test file of its own; it is the player-facing half of
// the same durability guarantee, so it is covered here rather than nowhere.
// ---------------------------------------------------------------------------

describe('export and import', () => {
  it('produces a dated filename and round-trips through import', () => {
    const state = buildState(6, 2);
    const { filename, json } = exportSaveToBlob(state, 'ABCD', new Date('2026-07-25T11:00:00Z'));
    expect(filename).toBe('forger2-ABCD-2026-07-25.json');
    const back = importSaveFromText(json);
    if (!back.ok) throw new Error(back.error.message);
    expect(back.value).toEqual(state);
  });

  it('sanitizes a hostile room name out of the filename', () => {
    const { filename } = exportSaveToBlob(buildState(1), '../../etc/passwd', new Date('2026-01-02T00:00:00Z'));
    expect(filename).toBe('forger2-etc-passwd-2026-01-02.json');
  });

  it('rejects hand-edited rubbish rather than loading it', () => {
    for (const junk of ['', 'not json', '{}', '{"v":1,"tick":0,"world":{},"players":{}}']) {
      expect(importSaveFromText(junk).ok).toBe(false);
    }
  });

  it('downloadSave warns instead of throwing when there is no DOM', () => {
    expect(typeof document).toBe('undefined');
    expect(() => downloadSave(buildState(1), 'ROOM')).not.toThrow();
  });
});
