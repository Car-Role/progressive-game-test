/**
 * Data-integrity tests for the 19 puzzles.
 *
 * Two of these are not ordinary hygiene checks and are the reason this file
 * exists at all:
 *
 *   - EVERY lights-out board is proved solvable with the engine's own
 *     `isSolvable()`. An unsolvable board is indistinguishable from a bug to
 *     the player, so it must be impossible to ship one.
 *   - EVERY puzzle has a non-empty hint. Puzzles that could only be finished by
 *     looking up the answer were a documented frustration with the game this
 *     one succeeds; the type makes a missing hint a compile error and this
 *     makes an empty one a test failure.
 */

import { describe, expect, it } from 'vitest';
import { SPRITE_FRAMES } from '../generated/assets.gen';
import { isSolvable } from '../systems/puzzle/verifiers';
import { ITEM_IDS } from './ids';
import { GALAXY_PUZZLE_IDS, PUZZLE_IDS } from './ids/content';
import type { PuzzleId } from './ids/content';
import type { Verifier } from './schema/content';
import { PUZZLES } from './puzzles';

const IDS = PUZZLE_IDS as readonly PuzzleId[];
const ITEMS = new Set<string>(ITEM_IDS);
const isSprite = (name: string): boolean => Object.hasOwn(SPRITE_FRAMES, name);

/** Every verifier in the tree, parents before children. */
function flatten(v: Verifier): Verifier[] {
  return v.v === 'all' ? [v, ...v.of.flatMap(flatten)] : [v];
}

/**
 * The documented `all` progress layout: `[len0, ...seg0, len1, ...seg1]`.
 * Re-implemented here rather than imported so the test proves the data matches
 * the *documented* scheme, not merely the current implementation of it.
 */
function splitSegments(progress: readonly number[], count: number): number[][] | null {
  const out: number[][] = [];
  let i = 0;
  for (let c = 0; c < count; c++) {
    const len = progress[i];
    if (len === undefined || !Number.isInteger(len) || len < 0) return null;
    const end = i + 1 + len;
    if (end > progress.length) return null;
    out.push(progress.slice(i + 1, end));
    i = end;
  }
  return i === progress.length ? out : null;
}

/** Mirror of `initialProgress`, written against the documented layout. */
function initial(v: Verifier): number[] {
  switch (v.v) {
    case 'sequence':
    case 'pattern':
    case 'state':
      return [];
    case 'lightsOut':
      return [...v.start];
    case 'offering':
      return v.slots.map(() => -1);
    case 'all': {
      const out: number[] = [];
      for (const child of v.of) {
        const seg = initial(child);
        out.push(seg.length, ...seg);
      }
      return out;
    }
  }
}

/**
 * How many distinct element indices a verifier can receive.
 *
 * Per kind, because "element" means something different to each: a lights-out
 * grid's inputs are cell indices with only two sprite states (lit, dark),
 * whereas a pattern's inputs index the sprite list directly.
 */
function requiredSprites(v: Verifier): number {
  switch (v.v) {
    case 'sequence':
      return v.order.length === 0 ? 0 : Math.max(...v.order) + 1;
    case 'pattern':
      return v.target.length === 0 ? 0 : Math.max(...v.target) + 1;
    case 'lightsOut':
      return 2; // one frame for lit, one for dark
    case 'offering':
      return v.slots.length;
    case 'state':
      return 1;
    case 'all':
      return Math.max(1, ...v.of.map(requiredSprites));
  }
}

describe('puzzles: completeness', () => {
  it('defines all 19 puzzles', () => {
    expect(Object.keys(PUZZLES).sort()).toEqual([...IDS].sort());
  });

  it('has exactly 19 entries', () => {
    expect(IDS).toHaveLength(19);
  });

  it('keys every entry by its own id', () => {
    for (const id of IDS) expect(PUZZLES[id].id).toBe(id);
  });

  it('distributes puzzles across five biomes', () => {
    const byBiome = new Map<string, number>();
    for (const id of IDS) {
      const b = PUZZLES[id].biome;
      byBiome.set(b, (byBiome.get(b) ?? 0) + 1);
    }
    expect([...byBiome.keys()].sort()).toEqual(['desert', 'fire', 'grass', 'graveyard', 'winter']);
    for (const [biome, n] of byBiome) expect(n, biome).toBeGreaterThanOrEqual(2);
  });

  it('places no puzzle in the void, which has no grid parcel', () => {
    for (const id of IDS) expect(PUZZLES[id].biome, id).not.toBe('void');
  });
});

describe('puzzles: hints are mandatory and real', () => {
  it('gives every puzzle a non-empty hint', () => {
    for (const id of IDS) {
      expect(String(PUZZLES[id].hint).length, id).toBeGreaterThan(0);
    }
  });

  it('uses a distinct hint key per puzzle', () => {
    const hints = IDS.map((id) => String(PUZZLES[id].hint));
    expect(new Set(hints).size).toBe(IDS.length);
  });

  it('offers every hint after a positive, finite number of attempts', () => {
    for (const id of IDS) {
      const after = PUZZLES[id].hintAfter;
      expect(after, id).toBeGreaterThan(0);
      expect(Number.isFinite(after), id).toBe(true);
    }
  });

  it('never makes a player fail more than six times before hinting', () => {
    for (const id of IDS) expect(PUZZLES[id].hintAfter, id).toBeLessThanOrEqual(6);
  });
});

describe('puzzles: verifier structure', () => {
  it('uses only the six supported kinds', () => {
    const kinds = new Set(IDS.flatMap((id) => flatten(PUZZLES[id].verifier)).map((v) => v.v));
    for (const k of kinds) {
      expect(['sequence', 'pattern', 'lightsOut', 'offering', 'state', 'all']).toContain(k);
    }
  });

  it('exercises all six kinds across the table', () => {
    const kinds = new Set(IDS.flatMap((id) => flatten(PUZZLES[id].verifier)).map((v) => v.v));
    expect([...kinds].sort()).toEqual(['all', 'lightsOut', 'offering', 'pattern', 'sequence', 'state']);
  });

  it('gives every sequence a non-empty order of non-negative indices', () => {
    for (const id of IDS) {
      for (const v of flatten(PUZZLES[id].verifier)) {
        if (v.v !== 'sequence') continue;
        expect(v.order.length, id).toBeGreaterThan(0);
        for (const n of v.order) expect(Number.isInteger(n) && n >= 0, `${id}: ${n}`).toBe(true);
      }
    }
  });

  it('gives every pattern a non-empty, duplicate-free target', () => {
    for (const id of IDS) {
      for (const v of flatten(PUZZLES[id].verifier)) {
        if (v.v !== 'pattern') continue;
        expect(v.target.length, id).toBeGreaterThan(0);
        expect(new Set(v.target).size, id).toBe(v.target.length);
      }
    }
  });

  it('gives every lightsOut board matching dimensions and binary cells', () => {
    for (const id of IDS) {
      for (const v of flatten(PUZZLES[id].verifier)) {
        if (v.v !== 'lightsOut') continue;
        expect(v.width, id).toBeGreaterThan(0);
        expect(v.height, id).toBeGreaterThan(0);
        expect(v.start.length, id).toBe(v.width * v.height);
        for (const c of v.start) expect([0, 1], id).toContain(c);
      }
    }
  });

  it('never ships an already-cleared lightsOut board', () => {
    for (const id of IDS) {
      for (const v of flatten(PUZZLES[id].verifier)) {
        if (v.v !== 'lightsOut') continue;
        expect(v.start.some((c) => c === 1), id).toBe(true);
      }
    }
  });

  it('gives every offering distinct pedestal positions', () => {
    for (const id of IDS) {
      for (const v of flatten(PUZZLES[id].verifier)) {
        if (v.v !== 'offering') continue;
        expect(v.slots.length, id).toBeGreaterThan(0);
        expect(new Set(v.slots.map((s) => s.at)).size, id).toBe(v.slots.length);
      }
    }
  });

  it('references only real ItemIds from offering slots', () => {
    for (const id of IDS) {
      for (const v of flatten(PUZZLES[id].verifier)) {
        if (v.v !== 'offering') continue;
        for (const slot of v.slots) expect(ITEMS.has(slot.item), `${id}: ${slot.item}`).toBe(true);
      }
    }
  });

  it('gives every state verifier at least one condition', () => {
    for (const id of IDS) {
      for (const v of flatten(PUZZLES[id].verifier)) {
        if (v.v !== 'state') continue;
        expect(v.all.length, id).toBeGreaterThan(0);
      }
    }
  });

  it('gives every all composite at least two children', () => {
    for (const id of IDS) {
      for (const v of flatten(PUZZLES[id].verifier)) {
        if (v.v !== 'all') continue;
        expect(v.of.length, id).toBeGreaterThanOrEqual(2);
      }
    }
  });

  it('nests all composites no more than one level deep', () => {
    for (const id of IDS) {
      const root = PUZZLES[id].verifier;
      if (root.v !== 'all') continue;
      for (const child of root.of) expect(child.v, id).not.toBe('all');
    }
  });
});

describe('puzzles: lights-out solvability', () => {
  // The load-bearing test in this file. GF(2) elimination over the exact
  // clamped adjacency the engine uses.
  it('proves every lights-out board reachable to a cleared grid', () => {
    for (const id of IDS) {
      for (const v of flatten(PUZZLES[id].verifier)) {
        if (v.v !== 'lightsOut') continue;
        expect(isSolvable(v), `${id} board is unsolvable`).toBe(true);
      }
    }
  });

  it('proves every puzzle solvable, composites included', () => {
    for (const id of IDS) expect(isSolvable(PUZZLES[id].verifier), id).toBe(true);
  });

  it('would reject a deliberately unsolvable board (the test has teeth)', () => {
    // A single lit cell on a 5x5 clamped board is the classic unsolvable case.
    const broken: Verifier = {
      v: 'lightsOut',
      width: 5,
      height: 5,
      start: [
        1, 0, 0, 0, 0,
        0, 0, 0, 0, 0,
        0, 0, 0, 0, 0,
        0, 0, 0, 0, 0,
        0, 0, 0, 0, 0,
      ],
    };
    expect(isSolvable(broken)).toBe(false);
  });
});

describe('puzzles: element sprites', () => {
  it('points every element sprite at a real frame', () => {
    for (const id of IDS) {
      for (const s of PUZZLES[id].elementSprites) {
        expect(isSprite(s), `${id} -> ${s}`).toBe(true);
      }
    }
  });

  it('gives every puzzle at least one element sprite', () => {
    for (const id of IDS) expect(PUZZLES[id].elementSprites.length, id).toBeGreaterThan(0);
  });

  it('supplies enough sprites for every element index the verifier can take', () => {
    for (const id of IDS) {
      const need = requiredSprites(PUZZLES[id].verifier);
      expect(PUZZLES[id].elementSprites.length, `${id} needs ${need}`).toBeGreaterThanOrEqual(need);
    }
  });

  it('keeps pattern targets inside the element range', () => {
    for (const id of IDS) {
      const n = PUZZLES[id].elementSprites.length;
      for (const v of flatten(PUZZLES[id].verifier)) {
        if (v.v !== 'pattern') continue;
        for (const target of v.target) expect(target, `${id}: ${target}`).toBeLessThan(n);
      }
    }
  });

  it('keeps sequence orders inside the element range', () => {
    for (const id of IDS) {
      const n = PUZZLES[id].elementSprites.length;
      for (const v of flatten(PUZZLES[id].verifier)) {
        if (v.v !== 'sequence') continue;
        for (const step of v.order) expect(step, `${id}: ${step}`).toBeLessThan(n);
      }
    }
  });
});

describe('puzzles: the all segment layout', () => {
  it('round-trips initial progress through the documented layout', () => {
    for (const id of IDS) {
      const v = PUZZLES[id].verifier;
      if (v.v !== 'all') continue;
      const segments = splitSegments(initial(v), v.of.length);
      expect(segments, `${id} did not parse`).not.toBeNull();
      expect(segments?.length).toBe(v.of.length);
      v.of.forEach((child, i) => {
        expect(segments?.[i], `${id} child ${i}`).toEqual(initial(child));
      });
    }
  });

  it('rejects a truncated segment array', () => {
    const v = PUZZLES.dark_bells.verifier;
    expect(v.v).toBe('all');
    if (v.v !== 'all') return;
    const progress = initial(v);
    expect(splitSegments(progress.slice(0, progress.length - 1), v.of.length)).toBeNull();
  });

  it('rejects trailing junk', () => {
    const v = PUZZLES.frozen_chest.verifier;
    expect(v.v).toBe('all');
    if (v.v !== 'all') return;
    expect(splitSegments([...initial(v), 7], v.of.length)).toBeNull();
  });
});

describe('puzzles: rewards', () => {
  it('gives every puzzle at least one reward', () => {
    for (const id of IDS) expect(PUZZLES[id].rewards.length, id).toBeGreaterThan(0);
  });

  it('references only real ItemIds in item rewards', () => {
    for (const id of IDS) {
      for (const reward of PUZZLES[id].rewards) {
        if (reward.r !== 'item') continue;
        expect(ITEMS.has(reward.item), `${id}: ${reward.item}`).toBe(true);
        expect(reward.n, id).toBeGreaterThan(0);
      }
    }
  });

  it('awards the Galaxy Seal across the four Galaxy puzzles', () => {
    let fragments = 0;
    for (const id of GALAXY_PUZZLE_IDS) {
      const got = PUZZLES[id].rewards
        .filter((r) => r.r === 'item' && r.item === 'galaxy_seal')
        .reduce((acc, r) => acc + (r.r === 'item' ? r.n : 0), 0);
      expect(got, `${id} awards no Galaxy Seal fragment`).toBeGreaterThan(0);
      fragments += got;
    }
    expect(GALAXY_PUZZLE_IDS).toHaveLength(4);
    expect(fragments).toBe(4);
  });

  it('awards no Galaxy Seal fragment from a non-Galaxy puzzle', () => {
    const galaxy = new Set<string>(GALAXY_PUZZLE_IDS);
    for (const id of IDS) {
      if (galaxy.has(id)) continue;
      const has = PUZZLES[id].rewards.some((r) => r.r === 'item' && r.item === 'galaxy_seal');
      expect(has, id).toBe(false);
    }
  });
});

describe('puzzles: the documented answers', () => {
  it('encodes the Skull Galaxy as the binary sequence 5-3-4-2-4', () => {
    const v = PUZZLES.skull_galaxy.verifier;
    expect(v.v).toBe('pattern');
    if (v.v !== 'pattern') return;
    const lit = new Set(v.target);
    const rows: number[] = [];
    for (let row = 0; row * 3 < PUZZLES.skull_galaxy.elementSprites.length; row++) {
      rows.push(
        (lit.has(row * 3 + 0) ? 4 : 0) + (lit.has(row * 3 + 1) ? 2 : 0) + (lit.has(row * 3 + 2) ? 1 : 0),
      );
    }
    expect(rows).toEqual([5, 3, 4, 2, 4]);
  });

  it('gates the Dark Bells on night and the Frozen Chest on a fire rod', () => {
    const bells = PUZZLES.dark_bells.verifier;
    expect(bells.v === 'all' && bells.of.some((c) => c.v === 'state' && c.all.some((x) => x.c === 'isNight'))).toBe(true);

    const chest = PUZZLES.frozen_chest.verifier;
    expect(
      chest.v === 'all' &&
        chest.of.some((c) => c.v === 'state' && c.all.some((x) => x.c === 'hasItem' && x.item === 'rod_fire')),
    ).toBe(true);
  });
});
