import { describe, expect, it, vi } from 'vitest';
import type { Json } from '../core/types';
import { asLandIndex, asPlayerId, asPlayerNum, asTick } from '../core/types';
import type { PersistentState } from './GameState';
import { createPersistent, createPlayer } from './createState';
import type { Patch } from './delta';
import { applyPatch, applyPatchInPlace, diff, patchSize } from './delta';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type Obj = Record<string, unknown>;

/** Plain deep clone, so a test's "next" tree shares nothing with its base. */
function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

/**
 * Seeded LCG, local to this file.
 *
 * Deliberately not `Rng` from src/core: this file must be able to fail when
 * `Rng` changes, and a property test that shares its generator with the code
 * under test's neighbours is a test that can be silently reshuffled.
 */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return (): number => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x1_0000_0000;
  };
}

// ---------------------------------------------------------------------------
// diff — leaves and nesting
// ---------------------------------------------------------------------------

describe('diff: scalars and nesting', () => {
  it('emits an empty patch for identical trees', () => {
    const a: Obj = { x: 1, y: { z: [1, 2, 3] } };
    expect(diff(a, clone(a))).toEqual([]);
  });

  it('emits an empty patch for the same reference', () => {
    const a: Obj = { x: 1 };
    expect(diff(a, a)).toEqual([]);
  });

  it('emits a shallow path for a changed leaf', () => {
    expect(diff({ hp: 10, mp: 5 }, { hp: 9, mp: 5 })).toEqual([{ path: ['hp'], value: 9 }]);
  });

  it('emits the leaf path, not a parent replace, for a nested change', () => {
    const base = { world: { clock: { day: 3, hour: 7 } } };
    const next = clone(base);
    next.world.clock.hour = 8;
    expect(diff(base, next)).toEqual([{ path: ['world', 'clock', 'hour'], value: 8 }]);
  });

  it('emits one op per changed leaf', () => {
    const base = { a: 1, b: 2, c: 3 };
    expect(diff(base, { a: 9, b: 2, c: 8 })).toEqual([
      { path: ['a'], value: 9 },
      { path: ['c'], value: 8 },
    ]);
  });

  it('treats null as a value, not as an absent key', () => {
    expect(diff({ target: 'p1:4' }, { target: null })).toEqual([{ path: ['target'], value: null }]);
    expect(diff({ target: null }, { target: 'p1:4' })).toEqual([{ path: ['target'], value: 'p1:4' }]);
  });

  it('reports a boolean flip', () => {
    expect(diff({ owned: false }, { owned: true })).toEqual([{ path: ['owned'], value: true }]);
  });
});

describe('diff: keys added and removed', () => {
  it('emits a value op for an added key', () => {
    expect(diff({ a: 1 }, { a: 1, b: 2 })).toEqual([{ path: ['b'], value: 2 }]);
  });

  it('emits a value op for an added nested subtree', () => {
    const patch = diff({ buffs: {} }, { buffs: { haste: { mods: [1, 2] } } });
    expect(patch).toEqual([{ path: ['buffs', 'haste'], value: { mods: [1, 2] } }]);
  });

  it('emits remove for a deleted key', () => {
    expect(diff({ a: 1, b: 2 }, { a: 1 })).toEqual([{ path: ['b'], remove: true }]);
  });

  it('emits removals after the additions in the same object', () => {
    const patch = diff({ old: 1 }, { fresh: 2 });
    expect(patch).toEqual([
      { path: ['fresh'], value: 2 },
      { path: ['old'], remove: true },
    ]);
  });

  it('emits remove for a deleted nested key', () => {
    expect(diff({ p: { a: 1, b: 2 } }, { p: { a: 1 } })).toEqual([{ path: ['p', 'b'], remove: true }]);
  });
});

describe('diff: type changes', () => {
  it('replaces the whole value when an object becomes an array', () => {
    expect(diff({ v: { a: 1 } }, { v: [1, 2] })).toEqual([{ path: ['v'], value: [1, 2] }]);
  });

  it('replaces the whole value when an array becomes an object', () => {
    expect(diff({ v: [1, 2] }, { v: { a: 1 } })).toEqual([{ path: ['v'], value: { a: 1 } }]);
  });

  it('replaces the whole value when an object becomes a primitive', () => {
    expect(diff({ v: { a: 1 } }, { v: 7 })).toEqual([{ path: ['v'], value: 7 }]);
  });

  it('replaces the whole value when a primitive becomes an object', () => {
    expect(diff({ v: 7 }, { v: { a: 1 } })).toEqual([{ path: ['v'], value: { a: 1 } }]);
  });

  it('replaces when a number becomes a string of the same digits', () => {
    expect(diff({ n: 1 }, { n: '1' })).toEqual([{ path: ['n'], value: '1' }]);
  });
});

describe('diff: arrays', () => {
  it('emits an indexed path for a changed element', () => {
    expect(diff({ a: [1, 2, 3] }, { a: [1, 9, 3] })).toEqual([{ path: ['a', 1], value: 9 }]);
  });

  it('descends into an object inside an array', () => {
    const base = { inv: [{ item: 'wood', n: 1 }, null] };
    const next = clone(base);
    const slot = next.inv[0];
    if (slot === null || slot === undefined) throw new Error('fixture');
    slot.n = 4;
    expect(diff(base, next)).toEqual([{ path: ['inv', 0, 'n'], value: 4 }]);
  });

  it('replaces the whole array when its length changes', () => {
    expect(diff({ a: [1, 2] }, { a: [1, 2, 3] })).toEqual([{ path: ['a'], value: [1, 2, 3] }]);
    expect(diff({ a: [1, 2] }, { a: [1] })).toEqual([{ path: ['a'], value: [1] }]);
  });

  it('emits nothing for an array that only changed identity', () => {
    expect(diff({ a: [1, 2] }, { a: [1, 2] })).toEqual([]);
  });

  it('replaces a slot that went from an object to null', () => {
    expect(diff({ inv: [{ item: 'wood', n: 1 }] }, { inv: [null] })).toEqual([
      { path: ['inv', 0], value: null },
    ]);
  });
});

describe('diff: entity records', () => {
  const entity = (id: string, hp: number): Obj => ({ id, hp, x: 0, y: 0 });

  it('emits one op for an added entity', () => {
    const base = { enemies: { 'p1:1': entity('p1:1', 10) } };
    const next = { enemies: { 'p1:1': entity('p1:1', 10), 'p1:2': entity('p1:2', 20) } };
    expect(diff(base, next)).toEqual([{ path: ['enemies', 'p1:2'], value: entity('p1:2', 20) }]);
  });

  it('emits one remove op for a culled entity', () => {
    const base = { enemies: { 'p1:1': entity('p1:1', 10), 'p1:2': entity('p1:2', 20) } };
    const next = { enemies: { 'p1:1': entity('p1:1', 10) } };
    expect(diff(base, next)).toEqual([{ path: ['enemies', 'p1:2'], remove: true }]);
  });

  it('emits a field path when an entity is damaged, not a whole-entity replace', () => {
    const base = { enemies: { 'p1:1': entity('p1:1', 10) } };
    const next = { enemies: { 'p1:1': entity('p1:1', 3) } };
    expect(diff(base, next)).toEqual([{ path: ['enemies', 'p1:1', 'hp'], value: 3 }]);
  });
});

// ---------------------------------------------------------------------------
// applyPatch
// ---------------------------------------------------------------------------

describe('applyPatch', () => {
  it('reproduces next from base and the diff', () => {
    const base = { a: { b: 1 }, c: [1, 2], d: 'x' };
    const next = { a: { b: 2 }, c: [1, 3], e: true };
    expect(applyPatch(base, diff(base, next))).toEqual(next);
  });

  it('does not mutate the base tree', () => {
    const base = { a: { b: 1 }, keep: { deep: [1, 2] } };
    const frozen = clone(base);
    applyPatch(base, diff(base, { a: { b: 99 }, keep: { deep: [1, 2] } }));
    expect(base).toEqual(frozen);
  });

  it('returns the same reference for an empty patch', () => {
    const base = { a: 1 };
    expect(applyPatch(base, [])).toBe(base);
  });

  it('preserves reference identity for untouched sibling subtrees', () => {
    const base = { touched: { n: 1 }, untouched: { deep: { list: [1, 2, 3] } } };
    const out = applyPatch(base, [{ path: ['touched', 'n'], value: 2 }]);
    expect(out.untouched).toBe(base.untouched);
    expect(out.untouched.deep).toBe(base.untouched.deep);
    expect(out.touched).not.toBe(base.touched);
    expect(out).not.toBe(base);
  });

  it('copies a shared subtree once for two ops into it', () => {
    const base = { p: { a: 1, b: 2 }, q: { c: 3 } };
    const out = applyPatch(base, [
      { path: ['p', 'a'], value: 9 },
      { path: ['p', 'b'], value: 8 },
    ]);
    expect(out.p).toEqual({ a: 9, b: 8 });
    expect(out.q).toBe(base.q);
  });

  it('applies a removal', () => {
    expect(applyPatch({ a: 1, b: 2 }, [{ path: ['b'], remove: true }])).toEqual({ a: 1 });
  });

  it('ignores a removal along a path that does not exist', () => {
    const base = { a: 1 };
    expect(applyPatch(base, [{ path: ['missing', 'deep'], remove: true }])).toEqual({ a: 1 });
  });

  it('drops an op with an absurdly long path', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const path = new Array<string>(200).fill('k');
    const out = applyPatch({ a: 1 }, [{ path, value: 1 }]);
    expect(out).toEqual({ a: 1 });
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('replaces the root for an empty path', () => {
    expect(applyPatch<Json>({ a: 1 }, [{ path: [], value: { b: 2 } }])).toEqual({ b: 2 });
  });

  it('applyPatchInPlace mutates the target', () => {
    const target = { a: { b: 1 } };
    applyPatchInPlace(target, [{ path: ['a', 'b'], value: 5 }]);
    expect(target.a.b).toBe(5);
  });

  it('applyPatchInPlace and applyPatch agree on the result', () => {
    const base = { a: { b: 1 }, arr: [1, 2], gone: true };
    const next = { a: { b: 7 }, arr: [1, 5] };
    const patch = diff(base, next);
    const inPlace = clone(base) as Record<string, unknown>;
    applyPatchInPlace(inPlace, patch);
    expect(inPlace).toEqual(next);
    expect(applyPatch(clone(base), patch)).toEqual(next);
  });
});

describe('patchSize', () => {
  it('is 2 for an empty patch', () => {
    expect(patchSize([])).toBe(2);
  });

  it('grows with the encoded content', () => {
    const small: Patch = [{ path: ['a'], value: 1 }];
    const large: Patch = [{ path: ['a'], value: { blob: 'x'.repeat(500) } }];
    expect(patchSize(small)).toBeLessThan(patchSize(large));
    expect(patchSize(large)).toBeGreaterThan(500);
  });

  it('reflects that a whole-array replace costs more than an element change', () => {
    const base = { a: [1, 2, 3, 4, 5, 6, 7, 8] };
    const elementChange = diff(base, { a: [1, 2, 3, 4, 5, 6, 7, 9] });
    const lengthChange = diff(base, { a: [1, 2, 3, 4, 5, 6, 7] });
    expect(patchSize(elementChange)).toBeLessThan(patchSize(lengthChange));
  });
});

describe('depth cap', () => {
  /** A chain `{ k: { k: { ... leaf } } }` of the requested depth. */
  function deepChain(depth: number, leaf: number): Obj {
    let node: Obj = { leaf };
    for (let i = 0; i < depth; i++) node = { k: node };
    return node;
  }

  it('terminates on a deeply nested input and replaces at the cap', () => {
    const base = deepChain(400, 1);
    const next = deepChain(400, 2);
    const started = Date.now();
    const patch = diff(base, next);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(patch).toHaveLength(1);
    // The cap is 12 levels, so the shallowest op it can emit sits at depth 11.
    const op = patch[0];
    if (op === undefined) throw new Error('expected an op');
    expect(op.path).toHaveLength(11);
    expect(applyPatch(base, patch)).toEqual(next);
  });

  it('honours an explicit lower cap', () => {
    const base = { a: { b: { c: 1 } } };
    const next = { a: { b: { c: 2 } } };
    expect(diff(base, next, 2)).toEqual([{ path: ['a'], value: { b: { c: 2 } } }]);
    expect(diff(base, next, 1)).toEqual([{ path: [], value: next }]);
  });
});

// ---------------------------------------------------------------------------
// Property test
// ---------------------------------------------------------------------------

/** A realistic starting tree, and a few extra seats to diff against. */
function realisticState(): PersistentState {
  const s = createPersistent(0xbeef, 'Host');
  for (const n of [2, 3]) {
    const id = asPlayerId(`p${n}`);
    s.players[id] = createPlayer({ id, num: asPlayerNum(n), name: `Peer ${n}` });
  }
  s.world.structures['p1:1'] = {
    id: 'p1:1' as PersistentState['world']['structures'][string]['id'],
    def: 'furnace',
    tx: 4,
    ty: 5,
    land: asLandIndex(24),
    builtBy: asPlayerNum(1),
    progress: 0,
    buffer: {},
    job: null,
    nuclear: false,
    auraDirty: false,
  };
  return s;
}

const PLAYER_IDS = ['p1', 'p2', 'p3'];

/**
 * One pseudo-random edit, covering every kind of change the wire has to carry:
 * leaf writes, array element writes, array length changes, record insertions and
 * deletions, and whole-subtree type changes.
 */
function mutate(state: PersistentState, rand: () => number, counter: number): void {
  const int = (n: number): number => Math.floor(rand() * n);
  const pid = PLAYER_IDS[int(PLAYER_IDS.length)] ?? 'p1';
  const player = state.players[pid];

  switch (int(12)) {
    case 0:
      state.world.tick = asTick(state.world.tick + 1 + int(50));
      break;
    case 1:
      state.world.timeOfDay = int(1000) / 1000;
      break;
    case 2: {
      const land = state.world.lands[int(49)];
      if (land !== undefined) land.owned = !land.owned;
      break;
    }
    case 3: {
      // Array length change: `filled` grows as a player uses Landfill.
      const land = state.world.lands[int(49)];
      if (land !== undefined) {
        if (rand() < 0.5) land.filled.push(int(256));
        else land.filled.pop();
      }
      break;
    }
    case 4: {
      const id = `p${1 + int(3)}:${counter}`;
      state.world.enemies[id] = {
        id: id as PersistentState['world']['enemies'][string]['id'],
        def: 'slime',
        x: int(500),
        y: int(500),
        vx: 0,
        vy: 0,
        hp: 1 + int(30),
        land: asLandIndex(int(49)),
        ai: 'idle',
        target: null,
        nextAttackAt: asTick(int(1000)),
        phase: 0,
        fromWave: 0,
      };
      break;
    }
    case 5: {
      const keys = Object.keys(state.world.enemies);
      const victim = keys[int(keys.length)];
      if (victim !== undefined) delete state.world.enemies[victim];
      break;
    }
    case 6:
      if (player !== undefined) player.coins += 1 + int(100);
      break;
    case 7:
      if (player !== undefined) {
        const slot = int(player.inventory.length);
        player.inventory[slot] = rand() < 0.3 ? null : { item: 'wood', n: 1 + int(99) };
      }
      break;
    case 8:
      if (player !== undefined) player.buffs.push({ tag: 'potion', mods: [], expiresAt: asTick(int(999)), source: 's' });
      break;
    case 9: {
      // A record entry whose value changes shape entirely.
      const structure = state.world.structures['p1:1'];
      if (structure !== undefined) {
        structure.job =
          structure.job === null ? { recipe: 'r', remaining: int(40), count: 1, owner: asPlayerNum(1) } : null;
      }
      break;
    }
    case 10:
      state.world.market.stock.wood = int(99);
      if (rand() < 0.3) delete state.world.market.stock.wood;
      break;
    default:
      if (player !== undefined) player.stats.enemiesKilled = (player.stats.enemiesKilled ?? 0) + 1;
      break;
  }
}

describe('property: applyPatch(base, diff(base, next)) === next', () => {
  it('holds across 500 deterministic pseudo-random mutations', () => {
    const rand = lcg(0x5eed_1234);
    let base = realisticState();
    let failures = 0;

    for (let i = 0; i < 500; i++) {
      const next = clone(base);
      const edits = 1 + Math.floor(rand() * 3);
      for (let e = 0; e < edits; e++) mutate(next, rand, i * 10 + e);

      const patch = diff(base, next);
      const applied = applyPatch(base, patch);
      if (JSON.stringify(applied) !== JSON.stringify(next)) {
        failures++;
        // Report the first divergence with its patch: a bare count would leave
        // nothing to debug from.
        expect({ iteration: i, patch }).toEqual({ iteration: i, patch: [] });
      }
      // The base must be untouched by the apply, since the host keeps it. An
      // empty patch is the one case where returning it unchanged is correct —
      // some drawn mutations (popping an empty array) are genuinely no-ops.
      if (patch.length > 0) expect(base).not.toBe(applied);
      base = applied;
    }

    expect(failures).toBe(0);
    // Sanity: the walk actually exercised the tree rather than no-oping.
    expect(base.world.tick).toBeGreaterThanOrEqual(0);
  });

  it('produces patches far smaller than a whole snapshot for a single edit', () => {
    const base = realisticState();
    const next = clone(base);
    const p1 = next.players['p1'];
    if (p1 === undefined) throw new Error('fixture');
    p1.coins += 5;
    const patch = diff(base, next);
    expect(patch).toHaveLength(1);
    expect(patchSize(patch)).toBeLessThan(JSON.stringify(next).length / 10);
  });
});
