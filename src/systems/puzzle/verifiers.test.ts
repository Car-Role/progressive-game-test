import { describe, expect, it } from 'vitest';
import { applyInput, initialProgress, isSatisfied, isSolvable, progressFraction } from './verifiers';
import type { PuzzleOutcome } from './verifiers';
import type { Verifier } from '../../data/schema/content';
import type { Condition } from '../../data/schema/effects';

type CondEval = (c: Condition) => boolean;

const yes: CondEval = () => true;
const no: CondEval = () => false;

const step = (
  v: Verifier,
  progress: readonly number[],
  input: readonly number[],
  evalCond: CondEval = yes,
): PuzzleOutcome => applyInput(v, progress, input, evalCond);

/** Feed a list of inputs, threading progress through. */
function drive(v: Verifier, inputs: readonly (readonly number[])[], evalCond: CondEval = yes): PuzzleOutcome {
  let progress = initialProgress(v);
  let last: PuzzleOutcome = { status: 'progress', next: progress, stage: 0 };
  for (const input of inputs) {
    last = applyInput(v, progress, input, evalCond);
    if (last.status === 'invalid') return last;
    progress = last.next;
  }
  return last;
}

// ---------------------------------------------------------------------------
// sequence
// ---------------------------------------------------------------------------

describe('sequence', () => {
  const bells: Verifier = { v: 'sequence', order: [2, 0, 3, 1], resetOnWrong: true };
  const lenient: Verifier = { v: 'sequence', order: [2, 0, 3, 1], resetOnWrong: false };

  it('starts empty and unsolved', () => {
    expect(initialProgress(bells)).toEqual([]);
    expect(isSatisfied(bells, [], yes)).toBe(false);
  });

  it('solves in order', () => {
    const out = drive(bells, [[2], [0], [3], [1]]);
    expect(out.status).toBe('solved');
    if (out.status !== 'invalid') expect(isSatisfied(bells, out.next, yes)).toBe(true);
  });

  it('reports intermediate progress with a stage', () => {
    const out = step(bells, [2], [0]);
    expect(out).toEqual({ status: 'progress', next: [2, 0], stage: 2 });
  });

  it('resets on a wrong input when resetOnWrong', () => {
    expect(step(bells, [2, 0], [0])).toEqual({ status: 'reset', next: [] });
  });

  it('ignores a wrong input when not resetOnWrong', () => {
    expect(step(lenient, [2, 0], [0])).toEqual({ status: 'progress', next: [2, 0], stage: 2 });
  });

  it('can still be solved after a reset', () => {
    const out = drive(bells, [[2], [1], [2], [0], [3], [1]]);
    expect(out.status).toBe('solved');
  });

  it('rejects a progress array that is not a prefix of the order', () => {
    expect(step(bells, [9, 9], [2]).status).toBe('invalid');
  });

  it('rejects multi-value input', () => {
    expect(step(bells, [], [2, 0]).status).toBe('invalid');
    expect(step(bells, [], []).status).toBe('invalid');
  });

  it('an empty order is vacuously satisfied', () => {
    const empty: Verifier = { v: 'sequence', order: [], resetOnWrong: true };
    expect(isSatisfied(empty, [], yes)).toBe(true);
    expect(progressFraction(empty, [])).toBe(1);
  });

  it('progressFraction rises monotonically to 1', () => {
    const fracs = [[], [2], [2, 0], [2, 0, 3], [2, 0, 3, 1]].map((p) => progressFraction(bells, p));
    expect(fracs).toEqual([0, 0.25, 0.5, 0.75, 1]);
    for (let i = 1; i < fracs.length; i++) {
      const a = fracs[i - 1];
      const b = fracs[i];
      if (a === undefined || b === undefined) continue;
      expect(b).toBeGreaterThan(a);
    }
  });
});

// ---------------------------------------------------------------------------
// pattern
// ---------------------------------------------------------------------------

describe('pattern', () => {
  const pond: Verifier = { v: 'pattern', target: [1, 3, 4] };

  it('starts empty', () => {
    expect(initialProgress(pond)).toEqual([]);
  });

  it('solves regardless of input order', () => {
    const a = drive(pond, [[1], [3], [4]]);
    const b = drive(pond, [[4], [1], [3]]);
    expect(a.status).toBe('solved');
    expect(b.status).toBe('solved');
    if (a.status !== 'invalid' && b.status !== 'invalid') expect(a.next).toEqual(b.next);
  });

  it('is order-independent when checking satisfaction', () => {
    expect(isSatisfied(pond, [4, 3, 1], yes)).toBe(true);
    expect(isSatisfied(pond, [1, 3, 4], yes)).toBe(true);
  });

  it('toggles membership off again', () => {
    const out = drive(pond, [[1], [1]]);
    expect(out).toEqual({ status: 'progress', next: [], stage: 0 });
  });

  it('is unsolved with an extra toggle', () => {
    const out = drive(pond, [[1], [3], [4], [7]]);
    expect(out.status).toBe('progress');
    expect(isSatisfied(pond, [1, 3, 4, 7], yes)).toBe(false);
  });

  it('is unsolved when a member is missing', () => {
    expect(isSatisfied(pond, [1, 3], yes)).toBe(false);
  });

  it('re-solves after toggling an extra off', () => {
    const out = drive(pond, [[1], [3], [4], [7], [7]]);
    expect(out.status).toBe('solved');
  });

  it('rejects a negative toggle index', () => {
    expect(step(pond, [], [-1]).status).toBe('invalid');
  });

  it('rejects malformed progress', () => {
    expect(step(pond, [1, -2], [3]).status).toBe('invalid');
  });

  it('an empty target is solved by an empty set', () => {
    const empty: Verifier = { v: 'pattern', target: [] };
    expect(isSatisfied(empty, [], yes)).toBe(true);
    expect(progressFraction(empty, [])).toBe(1);
    expect(progressFraction(empty, [1])).toBe(0);
  });

  it('progressFraction penalises extras', () => {
    expect(progressFraction(pond, [1, 3, 4])).toBe(1);
    expect(progressFraction(pond, [1])).toBeCloseTo(1 / 3);
    expect(progressFraction(pond, [1, 9])).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// lightsOut
// ---------------------------------------------------------------------------

describe('lightsOut', () => {
  // 3x3, one lit cell in the middle.
  const grid: Verifier = { v: 'lightsOut', width: 3, height: 3, start: [0, 0, 0, 0, 1, 0, 0, 0, 0] };
  const zeros = (n: number): number[] => new Array<number>(n).fill(0);

  it('initialProgress returns the declared start', () => {
    expect(initialProgress(grid)).toEqual([0, 0, 0, 0, 1, 0, 0, 0, 0]);
  });

  it('toggles the pressed cell and its four orthogonal neighbours', () => {
    const flat: Verifier = { v: 'lightsOut', width: 3, height: 3, start: zeros(9) };
    const out = step(flat, zeros(9), [4]);
    expect(out.status).toBe('progress');
    if (out.status === 'progress') expect(out.next).toEqual([0, 1, 0, 1, 1, 1, 0, 1, 0]);
  });

  it('clamps at the top-left corner', () => {
    const flat: Verifier = { v: 'lightsOut', width: 3, height: 3, start: zeros(9) };
    const out = step(flat, zeros(9), [0]);
    if (out.status === 'progress') expect(out.next).toEqual([1, 1, 0, 1, 0, 0, 0, 0, 0]);
  });

  it('clamps at the top-right corner', () => {
    const flat: Verifier = { v: 'lightsOut', width: 3, height: 3, start: zeros(9) };
    const out = step(flat, zeros(9), [2]);
    if (out.status === 'progress') expect(out.next).toEqual([0, 1, 1, 0, 0, 1, 0, 0, 0]);
  });

  it('clamps at the bottom-left corner', () => {
    const flat: Verifier = { v: 'lightsOut', width: 3, height: 3, start: zeros(9) };
    const out = step(flat, zeros(9), [6]);
    if (out.status === 'progress') expect(out.next).toEqual([0, 0, 0, 1, 0, 0, 1, 1, 0]);
  });

  it('clamps at the bottom-right corner', () => {
    const flat: Verifier = { v: 'lightsOut', width: 3, height: 3, start: zeros(9) };
    const out = step(flat, zeros(9), [8]);
    if (out.status === 'progress') expect(out.next).toEqual([0, 0, 0, 0, 0, 1, 0, 1, 1]);
  });

  it('clamps on a top edge (non-corner)', () => {
    const flat: Verifier = { v: 'lightsOut', width: 3, height: 3, start: zeros(9) };
    const out = step(flat, zeros(9), [1]);
    if (out.status === 'progress') expect(out.next).toEqual([1, 1, 1, 0, 1, 0, 0, 0, 0]);
  });

  it('clamps on a left edge (non-corner)', () => {
    const flat: Verifier = { v: 'lightsOut', width: 3, height: 3, start: zeros(9) };
    const out = step(flat, zeros(9), [3]);
    if (out.status === 'progress') expect(out.next).toEqual([1, 0, 0, 1, 1, 0, 1, 0, 0]);
  });

  it('does not wrap around a row', () => {
    const flat: Verifier = { v: 'lightsOut', width: 3, height: 3, start: zeros(9) };
    const out = step(flat, zeros(9), [3]);
    // Wrapping would also light index 5 (the far end of the same row).
    if (out.status === 'progress') expect(out.next[5]).toBe(0);
  });

  it('is a self-inverse: pressing twice restores the board', () => {
    const first = step(grid, initialProgress(grid), [0]);
    expect(first.status).not.toBe('invalid');
    if (first.status === 'invalid') return;
    const second = step(grid, first.next, [0]);
    if (second.status === 'invalid') return;
    expect(second.next).toEqual(initialProgress(grid));
  });

  it('solves a small board', () => {
    // 1x2 board, both lit: one press clears it, since a press on either cell
    // toggles both.
    const tiny: Verifier = { v: 'lightsOut', width: 2, height: 1, start: [1, 1] };
    const out = step(tiny, [1, 1], [0]);
    expect(out).toEqual({ status: 'solved', next: [0, 0] });
  });

  it('solves a 3x3 plus-shape board', () => {
    // The plus is exactly what one centre press produces, so pressing the
    // centre clears it.
    const plus: Verifier = { v: 'lightsOut', width: 3, height: 3, start: [0, 1, 0, 1, 1, 1, 0, 1, 0] };
    const out = step(plus, initialProgress(plus), [4]);
    expect(out.status).toBe('solved');
    if (out.status !== 'invalid') expect(out.next).toEqual(zeros(9));
  });

  it('is satisfied only when every cell is 0', () => {
    expect(isSatisfied(grid, zeros(9), yes)).toBe(true);
    expect(isSatisfied(grid, [0, 0, 0, 0, 1, 0, 0, 0, 0], yes)).toBe(false);
  });

  it('rejects an out-of-range press', () => {
    expect(step(grid, initialProgress(grid), [9]).status).toBe('invalid');
    expect(step(grid, initialProgress(grid), [-1]).status).toBe('invalid');
  });

  it('rejects a wrong-length board', () => {
    expect(step(grid, zeros(8), [0]).status).toBe('invalid');
    expect(isSatisfied(grid, zeros(8), yes)).toBe(false);
  });

  it('rejects a non-binary cell', () => {
    expect(step(grid, [0, 0, 0, 0, 2, 0, 0, 0, 0], [0]).status).toBe('invalid');
  });

  it('rejects degenerate dimensions', () => {
    const bad: Verifier = { v: 'lightsOut', width: 0, height: 3, start: [] };
    expect(step(bad, [], [0]).status).toBe('invalid');
    expect(isSatisfied(bad, [], yes)).toBe(false);
    expect(progressFraction(bad, [])).toBe(0);
  });

  it('progressFraction counts cleared cells', () => {
    expect(progressFraction(grid, [0, 0, 0, 0, 1, 0, 0, 0, 0])).toBeCloseTo(8 / 9);
    expect(progressFraction(grid, zeros(9))).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// isSolvable
// ---------------------------------------------------------------------------

describe('isSolvable', () => {
  it('accepts a board reached by pressing cells from cleared', () => {
    // Reachable by construction: start = press(4) applied to a cleared 3x3.
    const plus: Verifier = { v: 'lightsOut', width: 3, height: 3, start: [0, 1, 0, 1, 1, 1, 0, 1, 0] };
    expect(isSolvable(plus)).toBe(true);
  });

  it('accepts an already-cleared board', () => {
    expect(isSolvable({ v: 'lightsOut', width: 4, height: 4, start: new Array<number>(16).fill(0) })).toBe(true);
  });

  it('accepts every board on a 3x3 (its press matrix is invertible)', () => {
    for (let mask = 0; mask < 512; mask++) {
      const start = Array.from({ length: 9 }, (_, i) => (mask >> i) & 1);
      expect(isSolvable({ v: 'lightsOut', width: 3, height: 3, start })).toBe(true);
    }
  });

  it('rejects a known-unsolvable 4x4 board', () => {
    // The 4x4 press matrix has a 4-dimensional null space, so only 1/16 of the
    // 65536 boards are solvable. A single lit corner is not one of them.
    const one: Verifier = { v: 'lightsOut', width: 4, height: 4, start: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
    expect(isSolvable(one)).toBe(false);
  });

  it('agrees with brute force on 4x4: exactly 1/16 of boards are solvable', () => {
    let solvable = 0;
    for (let mask = 0; mask < 65536; mask++) {
      const start = Array.from({ length: 16 }, (_, i) => (mask >> i) & 1);
      if (isSolvable({ v: 'lightsOut', width: 4, height: 4, start })) solvable += 1;
    }
    expect(solvable).toBe(65536 / 16);
  });

  it('rejects a malformed board', () => {
    expect(isSolvable({ v: 'lightsOut', width: 3, height: 3, start: [0, 0] })).toBe(false);
    expect(isSolvable({ v: 'lightsOut', width: 3, height: 3, start: [0, 0, 0, 0, 5, 0, 0, 0, 0] })).toBe(false);
  });

  it('is trivially true for the kinds that cannot be unsolvable', () => {
    expect(isSolvable({ v: 'sequence', order: [1, 2], resetOnWrong: true })).toBe(true);
    expect(isSolvable({ v: 'pattern', target: [1] })).toBe(true);
    expect(isSolvable({ v: 'offering', slots: [{ at: 0, item: 'wood' }] })).toBe(true);
    expect(isSolvable({ v: 'state', all: [{ c: 'isNight' }] })).toBe(true);
  });

  it('recurses into an all composition', () => {
    const good: Verifier = { v: 'lightsOut', width: 3, height: 3, start: [0, 1, 0, 1, 1, 1, 0, 1, 0] };
    const bad: Verifier = { v: 'lightsOut', width: 4, height: 4, start: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
    expect(isSolvable({ v: 'all', of: [good] })).toBe(true);
    expect(isSolvable({ v: 'all', of: [good, bad] })).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// offering
// ---------------------------------------------------------------------------

describe('offering', () => {
  const pedestals: Verifier = {
    v: 'offering',
    slots: [
      { at: 10, item: 'wood' },
      { at: 20, item: 'stone' },
      { at: 30, item: 'iron_ore' },
    ],
  };

  it('starts with every pedestal empty', () => {
    expect(initialProgress(pedestals)).toEqual([-1, -1, -1]);
  });

  it('reports partial progress then completion', () => {
    let out = step(pedestals, initialProgress(pedestals), [10, 0]);
    expect(out).toEqual({ status: 'progress', next: [0, -1, -1], stage: 1 });
    if (out.status === 'invalid') return;
    out = step(pedestals, out.next, [20, 1]);
    expect(out.status).toBe('progress');
    if (out.status === 'invalid') return;
    out = step(pedestals, out.next, [30, 2]);
    expect(out).toEqual({ status: 'solved', next: [0, 1, 2] });
  });

  it('keeps a wrong item on the pedestal without solving', () => {
    const out = step(pedestals, initialProgress(pedestals), [10, 1]);
    expect(out).toEqual({ status: 'progress', next: [1, -1, -1], stage: 0 });
  });

  it('allows swapping a wrong item for the right one', () => {
    const out = drive(pedestals, [[10, 1], [10, 0], [20, 1], [30, 2]]);
    expect(out.status).toBe('solved');
  });

  it('is order-independent across pedestals', () => {
    const out = drive(pedestals, [[30, 2], [10, 0], [20, 1]]);
    expect(out.status).toBe('solved');
  });

  it('is satisfied only when every pedestal is correct', () => {
    expect(isSatisfied(pedestals, [0, 1, 2], yes)).toBe(true);
    expect(isSatisfied(pedestals, [0, 1, -1], yes)).toBe(false);
    expect(isSatisfied(pedestals, [0, 1, 0], yes)).toBe(false);
  });

  it('rejects an unknown pedestal position', () => {
    expect(step(pedestals, initialProgress(pedestals), [99, 0]).status).toBe('invalid');
  });

  it('rejects an item index outside the offering vocabulary', () => {
    expect(step(pedestals, initialProgress(pedestals), [10, 3]).status).toBe('invalid');
    expect(step(pedestals, initialProgress(pedestals), [10, -2]).status).toBe('invalid');
  });

  it('rejects a wrong-length progress array', () => {
    expect(step(pedestals, [-1, -1], [10, 0]).status).toBe('invalid');
  });

  it('rejects an input that is not a pair', () => {
    expect(step(pedestals, initialProgress(pedestals), [10]).status).toBe('invalid');
    expect(step(pedestals, initialProgress(pedestals), [10, 0, 0]).status).toBe('invalid');
  });

  it('treats two pedestals wanting the same item as interchangeable', () => {
    const twins: Verifier = {
      v: 'offering',
      slots: [
        { at: 1, item: 'wood' },
        { at: 2, item: 'wood' },
      ],
    };
    expect(isSatisfied(twins, [1, 0], yes)).toBe(true);
  });

  it('progressFraction rises to 1', () => {
    expect(progressFraction(pedestals, [-1, -1, -1])).toBe(0);
    expect(progressFraction(pedestals, [0, -1, -1])).toBeCloseTo(1 / 3);
    expect(progressFraction(pedestals, [0, 1, 2])).toBe(1);
    expect(progressFraction(pedestals, [0, 1])).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// state
// ---------------------------------------------------------------------------

describe('state', () => {
  const obelisk: Verifier = { v: 'state', all: [{ c: 'isNight' }] };

  it('solves when every condition holds', () => {
    expect(step(obelisk, [], [0], yes)).toEqual({ status: 'solved', next: [1] });
  });

  it('resets when a condition fails', () => {
    expect(step(obelisk, [], [0], no)).toEqual({ status: 'reset', next: [] });
  });

  it('requires every condition in all', () => {
    const both: Verifier = { v: 'state', all: [{ c: 'isNight' }, { c: 'weather', weather: 'storm' }] };
    let calls = 0;
    const half = (_c: Condition): boolean => {
      calls += 1;
      return calls === 1;
    };
    expect(step(both, [], [0], half).status).toBe('reset');
  });

  it('is satisfied purely from the world, not from progress', () => {
    expect(isSatisfied(obelisk, [], yes)).toBe(true);
    expect(isSatisfied(obelisk, [], no)).toBe(false);
  });

  it('an empty condition list is vacuously satisfied', () => {
    expect(isSatisfied({ v: 'state', all: [] }, [], no)).toBe(true);
  });

  it('progressFraction reads the solve marker', () => {
    expect(progressFraction(obelisk, [])).toBe(0);
    expect(progressFraction(obelisk, [1])).toBe(1);
  });

  it('rejects malformed input without consulting the world', () => {
    expect(step(obelisk, [], [Number.NaN], yes).status).toBe('invalid');
  });
});

// ---------------------------------------------------------------------------
// all
// ---------------------------------------------------------------------------

describe('all', () => {
  const child0: Verifier = { v: 'sequence', order: [1, 2], resetOnWrong: true };
  const child1: Verifier = { v: 'pattern', target: [5] };
  const combo: Verifier = { v: 'all', of: [child0, child1] };

  it('partitions initial progress into length-prefixed segments', () => {
    expect(initialProgress(combo)).toEqual([0, 0]);
  });

  it('routes input to the addressed child', () => {
    const out = step(combo, initialProgress(combo), [0, 1]);
    expect(out).toEqual({ status: 'progress', next: [1, 1, 0], stage: 0 });
  });

  it('is unsolved when only one child is satisfied', () => {
    const out = drive(combo, [[0, 1], [0, 2]]);
    expect(out.status).toBe('progress');
    if (out.status === 'progress') expect(out.stage).toBe(1);
    if (out.status !== 'invalid') expect(isSatisfied(combo, out.next, yes)).toBe(false);
  });

  it('solves when both children are satisfied', () => {
    const out = drive(combo, [[0, 1], [0, 2], [1, 5]]);
    expect(out.status).toBe('solved');
    if (out.status !== 'invalid') expect(isSatisfied(combo, out.next, yes)).toBe(true);
  });

  it('solves regardless of which child is completed first', () => {
    const out = drive(combo, [[1, 5], [0, 1], [0, 2]]);
    expect(out.status).toBe('solved');
  });

  it('propagates a child reset', () => {
    const out = drive(combo, [[0, 1], [0, 9]]);
    expect(out.status).toBe('reset');
  });

  it('rejects an out-of-range child index', () => {
    expect(step(combo, initialProgress(combo), [2, 1]).status).toBe('invalid');
    expect(step(combo, initialProgress(combo), [-1, 1]).status).toBe('invalid');
    expect(step(combo, initialProgress(combo), []).status).toBe('invalid');
  });

  it('rejects a segment layout that does not parse', () => {
    expect(step(combo, [5, 1], [0, 1]).status).toBe('invalid');
    expect(step(combo, [0], [0, 1]).status).toBe('invalid');
    expect(step(combo, [0, 0, 0], [0, 1]).status).toBe('invalid');
    expect(isSatisfied(combo, [0, 0, 0], yes)).toBe(false);
  });

  it('rejects an invalid child outcome', () => {
    // Child 0's segment is not a prefix of its order.
    expect(step(combo, [2, 9, 9, 0], [0, 1]).status).toBe('invalid');
  });

  it('averages child progress fractions', () => {
    expect(progressFraction(combo, [0, 0])).toBe(0);
    expect(progressFraction(combo, [1, 1, 0])).toBeCloseTo(0.25);
    expect(progressFraction(combo, [2, 1, 2, 1, 5])).toBe(1);
    expect(progressFraction(combo, [7, 1])).toBe(0);
  });

  it('an empty composition is vacuously satisfied', () => {
    const empty: Verifier = { v: 'all', of: [] };
    expect(initialProgress(empty)).toEqual([]);
    expect(isSatisfied(empty, [], yes)).toBe(true);
    expect(progressFraction(empty, [])).toBe(1);
    expect(step(empty, [], [0]).status).toBe('invalid');
  });

  it('nests', () => {
    const nested: Verifier = { v: 'all', of: [{ v: 'all', of: [child1] }] };
    const out = drive(nested, [[0, 0, 5]]);
    expect(out.status).toBe('solved');
  });

  it('terminates on a pathologically deep nesting', () => {
    let deep: Verifier = child1;
    for (let i = 0; i < 12; i++) deep = { v: 'all', of: [deep] };
    const input = new Array<number>(12).fill(0).concat([5]);
    expect(step(deep, initialProgress(deep), input).status).toBe('invalid');
  });
});

// ---------------------------------------------------------------------------
// Network-facing hardening
// ---------------------------------------------------------------------------

describe('malformed input hardening', () => {
  const kinds: Verifier[] = [
    { v: 'sequence', order: [1, 2], resetOnWrong: true },
    { v: 'pattern', target: [1, 2] },
    { v: 'lightsOut', width: 2, height: 2, start: [0, 1, 0, 0] },
    { v: 'offering', slots: [{ at: 0, item: 'wood' }] },
    { v: 'state', all: [{ c: 'isNight' }] },
    { v: 'all', of: [{ v: 'pattern', target: [1] }] },
  ];

  const junk: readonly number[][] = [
    [Number.NaN],
    [Number.POSITIVE_INFINITY],
    [Number.NEGATIVE_INFINITY],
    [1.5],
    [-1],
    [999999999],
    [Number.MAX_SAFE_INTEGER],
    new Array<number>(5000).fill(0),
  ];

  it('never solves on junk input', () => {
    for (const v of kinds) {
      const progress = initialProgress(v);
      for (const input of junk) {
        const out = applyInput(v, progress, input, yes);
        expect(out.status).not.toBe('solved');
        if (out.status !== 'invalid') expect(Array.isArray(out.next)).toBe(true);
      }
    }
  });

  it('rejects non-finite and fractional values outright', () => {
    for (const v of kinds) {
      const progress = initialProgress(v);
      for (const input of [[Number.NaN], [Number.POSITIVE_INFINITY], [1.5], [-0.5]]) {
        expect(applyInput(v, progress, input, yes).status).toBe('invalid');
      }
    }
  });

  it('rejects junk progress arrays', () => {
    for (const v of kinds) {
      for (const progress of junk) {
        const out = applyInput(v, progress, [0], yes);
        // `state` legitimately ignores progress, so a solve is possible there;
        // what must hold everywhere is that the outcome is well-formed and that
        // a non-integer progress array can never satisfy a verifier.
        expect(['invalid', 'reset', 'progress', 'solved']).toContain(out.status);
        expect(isSatisfied(v, progress, yes) && progress.some((x) => !Number.isInteger(x))).toBe(false);
        expect(Number.isFinite(progressFraction(v, progress))).toBe(true);
      }
    }
  });

  it('rejects an oversized array everywhere', () => {
    const huge = new Array<number>(100_000).fill(0);
    for (const v of kinds) {
      expect(applyInput(v, huge, [0], yes).status).toBe('invalid');
      expect(applyInput(v, initialProgress(v), huge, yes).status).toBe('invalid');
      expect(isSatisfied(v, huge, yes)).toBe(false);
      expect(progressFraction(v, huge)).toBe(0);
    }
  });

  it('rejects an empty input everywhere', () => {
    for (const v of kinds) {
      expect(applyInput(v, initialProgress(v), [], yes).status).toBe('invalid');
    }
  });

  it('keeps progressFraction inside 0..1 for every kind and any progress', () => {
    for (const v of kinds) {
      for (const progress of [...junk, [], [0], [0, 0, 0, 0, 0, 0]]) {
        const f = progressFraction(v, progress);
        expect(f).toBeGreaterThanOrEqual(0);
        expect(f).toBeLessThanOrEqual(1);
      }
    }
  });

  it('never mutates the incoming progress array', () => {
    for (const v of kinds) {
      const progress = initialProgress(v);
      const copy = [...progress];
      applyInput(v, progress, [0], yes);
      expect(progress).toEqual(copy);
    }
  });
});
