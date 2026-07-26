import { describe, expect, it } from 'vitest';
import type { Migration } from './migrate';
import { CURRENT_SCHEMA_VERSION, MIGRATIONS, migrateSnapshot, needsMigration } from './migrate';
import type { Snapshot } from './serialize';
import { fromSnapshot, toSnapshot } from './serialize';
import { createPersistent } from './createState';

// ---------------------------------------------------------------------------
// Example chains live here, not in the shipped MIGRATIONS array.
//
// The runner is the part that has to be right, and it is otherwise untestable
// until the first real migration exists. Adding these to `MIGRATIONS` to test
// them would ship fictional schema versions to players.
// ---------------------------------------------------------------------------

/** Records the order in which steps ran, so ascending order is observable. */
function twoHop(log: number[]): readonly Migration[] {
  return [
    {
      from: 1,
      to: 2,
      up: (s): Record<string, unknown> => {
        log.push(1);
        return { ...s, addedInV2: true, trail: [...((s['trail'] as number[]) ?? []), 2] };
      },
    },
    {
      from: 2,
      to: 3,
      up: (s): Record<string, unknown> => {
        log.push(2);
        return { ...s, addedInV3: true, trail: [...((s['trail'] as number[]) ?? []), 3] };
      },
    },
  ];
}

const raw = (v: number, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ v, ...extra });

function expectErr(r: { ok: boolean; error?: string }): string {
  expect(r.ok).toBe(false);
  return r.error ?? '';
}

// ---------------------------------------------------------------------------

describe('shipped state', () => {
  it('is at v1 with an empty chain', () => {
    expect(CURRENT_SCHEMA_VERSION).toBe(1);
    expect(MIGRATIONS).toEqual([]);
  });

  it('needsMigration only for older integer versions', () => {
    expect(needsMigration(CURRENT_SCHEMA_VERSION - 1)).toBe(true);
    expect(needsMigration(CURRENT_SCHEMA_VERSION)).toBe(false);
    expect(needsMigration(CURRENT_SCHEMA_VERSION + 1)).toBe(false);
    expect(needsMigration(0.5)).toBe(false);
    expect(needsMigration(Number.NaN)).toBe(false);
  });
});

describe('no-op', () => {
  it('returns the input untouched when it is already current', () => {
    const log: number[] = [];
    const input = raw(3, { world: {} });
    const r = migrateSnapshot(input, 3, twoHop(log));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toBe(input);
    expect(log).toEqual([]);
  });
});

describe('chains', () => {
  it('applies a two-hop chain in ascending order', () => {
    const log: number[] = [];
    const r = migrateSnapshot(raw(1), 3, twoHop(log));
    if (!r.ok) throw new Error(r.error);
    expect(log).toEqual([1, 2]);
    expect(r.value['trail']).toEqual([2, 3]);
    expect(r.value['addedInV2']).toBe(true);
    expect(r.value['addedInV3']).toBe(true);
  });

  it('stamps the version itself, so a migration cannot forget to', () => {
    const chain: readonly Migration[] = [
      { from: 1, to: 2, up: (s): Record<string, unknown> => ({ ...s }) },
      { from: 2, to: 3, up: (s): Record<string, unknown> => ({ ...s, v: 99 }) },
    ];
    const r = migrateSnapshot(raw(1), 3, chain);
    if (!r.ok) throw new Error(r.error);
    expect(r.value['v']).toBe(3);
  });

  it('stops at the requested version rather than running the whole chain', () => {
    const log: number[] = [];
    const r = migrateSnapshot(raw(1), 2, twoHop(log));
    if (!r.ok) throw new Error(r.error);
    expect(log).toEqual([1]);
    expect(r.value['addedInV3']).toBeUndefined();
  });

  it('reports a gap in the chain', () => {
    // 1 -> 2 exists, 2 -> 3 does not.
    const chain: readonly Migration[] = [{ from: 1, to: 2, up: (s): Record<string, unknown> => s }];
    const msg = expectErr(migrateSnapshot(raw(1), 3, chain));
    expect(msg).toContain('gap at v2');
  });

  it('reports a missing first step', () => {
    expect(expectErr(migrateSnapshot(raw(1), 2, []))).toContain('gap at v1');
  });

  it('rejects a step that does not advance the version', () => {
    const chain: readonly Migration[] = [{ from: 1, to: 1, up: (s): Record<string, unknown> => s }];
    expect(expectErr(migrateSnapshot(raw(1), 2, chain))).toContain('does not advance');
  });

  it('rejects a step that overshoots the target', () => {
    const chain: readonly Migration[] = [{ from: 1, to: 5, up: (s): Record<string, unknown> => s }];
    expect(expectErr(migrateSnapshot(raw(1), 3, chain))).toContain('overshoots');
  });
});

describe('hostile input', () => {
  it('errors distinguishably for a save from a newer build', () => {
    const msg = expectErr(migrateSnapshot(raw(9), 1, []));
    // A player opening a future save must be told to update. It must not be
    // reported as corruption, and it must never be rewritten downwards.
    expect(msg).toContain('newer version');
    expect(msg).toContain('Update the game');
  });

  it('errors when the version is missing or not an integer', () => {
    expect(expectErr(migrateSnapshot({}, 1, []))).toContain('no usable schema version');
    expect(expectErr(migrateSnapshot(raw(1.5), 2, []))).toContain('no usable schema version');
    expect(expectErr(migrateSnapshot({ v: '1' }, 2, []))).toContain('no usable schema version');
  });

  it('catches a throwing migration instead of losing the save', () => {
    const chain: readonly Migration[] = [
      {
        from: 1,
        to: 2,
        up: (): Record<string, unknown> => {
          throw new Error('bad assumption');
        },
      },
    ];
    const msg = expectErr(migrateSnapshot(raw(1), 2, chain));
    expect(msg).toContain('threw');
    expect(msg).toContain('bad assumption');
  });

  it('rejects a migration that returns a non-object', () => {
    const chain = [
      { from: 1, to: 2, up: (): Record<string, unknown> => null as unknown as Record<string, unknown> },
    ] as const;
    expect(expectErr(migrateSnapshot(raw(1), 2, chain))).toContain('did not return an object');
    const arrayChain = [
      { from: 1, to: 2, up: (): Record<string, unknown> => [] as unknown as Record<string, unknown> },
    ] as const;
    expect(expectErr(migrateSnapshot(raw(1), 2, arrayChain))).toContain('did not return an object');
  });
});

describe('validation is the safety net', () => {
  /** A real v1 snapshot, relabelled as v0 so it needs one hop. */
  function oldSnapshot(): Record<string, unknown> {
    const snap = toSnapshot(createPersistent(4242, 'Host'));
    return { ...(snap as unknown as Record<string, unknown>), v: 0 };
  }

  it('a correct migration produces a snapshot fromSnapshot accepts', () => {
    const chain: readonly Migration[] = [
      {
        from: 0,
        to: 1,
        up: (s): Record<string, unknown> => ({ ...s, world: { ...(s['world'] as Record<string, unknown>), dayCount: 5 } }),
      },
    ];
    const migrated = migrateSnapshot(oldSnapshot(), 1, chain);
    if (!migrated.ok) throw new Error(migrated.error);
    const restored = fromSnapshot(migrated.value as unknown as Snapshot);
    if (!restored.ok) throw new Error(restored.error.message);
    expect(restored.value.world.dayCount).toBe(5);
  });

  it('a migration returning a bad shape is caught afterwards, not trusted', () => {
    const chain: readonly Migration[] = [
      {
        from: 0,
        to: 1,
        // Plausible bug: a migration that rewrites `lands` and drops entries.
        up: (s): Record<string, unknown> => ({
          ...s,
          world: { ...(s['world'] as Record<string, unknown>), lands: [] },
        }),
      },
    ];
    const migrated = migrateSnapshot(oldSnapshot(), 1, chain);
    expect(migrated.ok).toBe(true);
    if (!migrated.ok) return;
    const restored = fromSnapshot(migrated.value as unknown as Snapshot);
    expect(restored.ok).toBe(false);
    if (restored.ok) return;
    expect(restored.error.kind).toBe('schemaMismatch');
    expect(restored.error.path).toBe('world.lands');
  });

  it('a migration that corrupts a vital is caught by fromSnapshot', () => {
    const chain: readonly Migration[] = [
      {
        from: 0,
        to: 1,
        up: (s): Record<string, unknown> => {
          const players = { ...(s['players'] as Record<string, Record<string, unknown>>) };
          const p1 = players['p1'];
          if (p1 !== undefined) players['p1'] = { ...p1, health: Number.NaN };
          return { ...s, players };
        },
      },
    ];
    const migrated = migrateSnapshot(oldSnapshot(), 1, chain);
    if (!migrated.ok) throw new Error(migrated.error);
    const restored = fromSnapshot(migrated.value as unknown as Snapshot);
    expect(restored.ok).toBe(false);
    if (restored.ok) return;
    expect(restored.error.kind).toBe('corruptField');
    expect(restored.error.path).toBe('players.p1.health');
  });
});
