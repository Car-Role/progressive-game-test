import { describe, it, expect } from 'vitest';
import { Rng, hashString } from './Rng';
import type { RngState } from './Rng';
import type { AssertJson } from './types';

function take(rng: Rng, n: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(rng.next());
  return out;
}

describe('Rng determinism', () => {
  it('produces identical 1000-value sequences for the same numeric seed', () => {
    expect(take(new Rng(12345), 1000)).toEqual(take(new Rng(12345), 1000));
  });

  it('produces identical sequences for the same string seed', () => {
    expect(take(new Rng('A4C7EK'), 1000)).toEqual(take(new Rng('A4C7EK'), 1000));
  });

  it('diverges for different seeds', () => {
    const a = take(new Rng(1), 1000);
    const b = take(new Rng(2), 1000);
    expect(a).not.toEqual(b);
    // Sanity: they should differ almost everywhere, not just in one position.
    const same = a.filter((v, i) => v === b[i]).length;
    expect(same).toBeLessThan(5);
  });

  it('emits uint32 values only', () => {
    const rng = new Rng('uint32');
    for (let i = 0; i < 2000; i++) {
      const v = rng.next();
      expect(Number.isInteger(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(0xffffffff);
    }
  });

  it('never returns the same value 3 times in a row (no degenerate state)', () => {
    const rng = new Rng(0);
    let prev = rng.next();
    let run = 1;
    for (let i = 0; i < 5000; i++) {
      const v = rng.next();
      run = v === prev ? run + 1 : 1;
      expect(run).toBeLessThan(3);
      prev = v;
    }
  });

  it('accepts a non-integer numeric seed without collapsing to zero', () => {
    expect(take(new Rng(0.5), 5)).not.toEqual(take(new Rng(0), 5));
  });
});

describe('Rng float / range / bool', () => {
  it('float stays in [0, 1)', () => {
    const rng = new Rng('float');
    for (let i = 0; i < 20000; i++) {
      const v = rng.float();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it('float mean is near 0.5', () => {
    const rng = new Rng('mean');
    let sum = 0;
    const n = 100000;
    for (let i = 0; i < n; i++) sum += rng.float();
    expect(Math.abs(sum / n - 0.5)).toBeLessThan(0.01);
  });

  it('range stays within [min, max)', () => {
    const rng = new Rng('range');
    for (let i = 0; i < 10000; i++) {
      const v = rng.range(-3.5, 7.25);
      expect(v).toBeGreaterThanOrEqual(-3.5);
      expect(v).toBeLessThan(7.25);
    }
  });

  it('bool honours the probability argument', () => {
    const rng = new Rng('bool');
    let hits = 0;
    const n = 100000;
    for (let i = 0; i < n; i++) if (rng.bool(0.25)) hits++;
    expect(Math.abs(hits / n - 0.25)).toBeLessThan(0.01);
    expect(rng.bool(0)).toBe(false);
    expect(rng.bool(1)).toBe(true);
  });
});

describe('Rng.int', () => {
  it('respects bounds and never returns maxExclusive', () => {
    const rng = new Rng('int');
    const seen = new Set<number>();
    for (let i = 0; i < 20000; i++) {
      const v = rng.int(3, 7);
      expect(v).toBeGreaterThanOrEqual(3);
      expect(v).toBeLessThan(7);
      seen.add(v);
    }
    expect([...seen].sort()).toEqual([3, 4, 5, 6]);
  });

  it('handles negative ranges', () => {
    const rng = new Rng('neg');
    for (let i = 0; i < 5000; i++) {
      const v = rng.int(-10, -2);
      expect(v).toBeGreaterThanOrEqual(-10);
      expect(v).toBeLessThan(-2);
    }
  });

  it('throws on an empty or non-integer range', () => {
    const rng = new Rng(1);
    expect(() => rng.int(5, 5)).toThrow();
    expect(() => rng.int(5, 4)).toThrow();
    expect(() => rng.int(0, 1.5)).toThrow();
  });
});

describe('Rng serialization', () => {
  it('RngState is provably JSON-safe', () => {
    const jsonSafe: AssertJson<RngState> = true;
    expect(jsonSafe).toBe(true);
  });

  it('survives JSON round-trip', () => {
    const rng = new Rng('json');
    take(rng, 17);
    const state = rng.serialize();
    const revived = JSON.parse(JSON.stringify(state)) as RngState;
    expect(revived).toEqual(state);
    expect(take(Rng.deserialize(revived), 50)).toEqual(take(rng.clone(), 50));
  });

  it('continues identically after a mid-stream snapshot and restore', () => {
    const rng = new Rng('midstream');
    take(rng, 500);
    const snapshot = rng.serialize();
    const tail = take(rng, 500);

    const restored = Rng.deserialize(snapshot);
    expect(take(restored, 500)).toEqual(tail);
  });

  it('clone is independent of the original', () => {
    const rng = new Rng('clone');
    take(rng, 10);
    const copy = rng.clone();
    expect(take(copy, 100)).toEqual(take(rng, 100));
    take(copy, 5);
    expect(copy.serialize()).not.toEqual(rng.serialize());
  });

  it('serialized state carries a version tag', () => {
    expect(new Rng(1).serialize().v).toBe(1);
  });
});

describe('Rng.fork', () => {
  it('does not advance the parent', () => {
    const rng = new Rng('fork-parent');
    take(rng, 13);
    const before = rng.serialize();
    rng.fork('terrain:24');
    rng.fork('loot:24');
    expect(rng.serialize()).toEqual(before);
  });

  it('gives different streams for different labels', () => {
    const rng = new Rng('fork-labels');
    const a = take(rng.fork('terrain:24'), 200);
    const b = take(rng.fork('loot:24'), 200);
    expect(a).not.toEqual(b);
  });

  it('gives adjacent land indices different streams', () => {
    const rng = new Rng('fork-lands');
    expect(take(rng.fork('terrain:24'), 100)).not.toEqual(take(rng.fork('terrain:25'), 100));
  });

  it('is reproducible for the same label and parent state', () => {
    const rng = new Rng('fork-repro');
    take(rng, 7);
    const a = take(rng.fork('terrain:0'), 300);
    const b = take(rng.fork('terrain:0'), 300);
    expect(a).toEqual(b);
  });

  it('depends on the parent state, not only the label', () => {
    const p1 = new Rng('fork-state');
    const p2 = new Rng('fork-state');
    take(p2, 1);
    expect(take(p1.fork('x'), 50)).not.toEqual(take(p2.fork('x'), 50));
  });

  it('forks survive parent serialization', () => {
    const rng = new Rng('fork-serial');
    take(rng, 40);
    const revived = Rng.deserialize(rng.serialize());
    expect(take(revived.fork('loot:3'), 100)).toEqual(take(rng.fork('loot:3'), 100));
  });
});

describe('Rng.pick / weighted', () => {
  it('pick throws on an empty array', () => {
    expect(() => new Rng(1).pick([])).toThrow();
  });

  it('pick covers every element', () => {
    const rng = new Rng('pick');
    const arr = ['a', 'b', 'c', 'd'] as const;
    const seen = new Set<string>();
    for (let i = 0; i < 1000; i++) seen.add(rng.pick(arr));
    expect(seen.size).toBe(4);
  });

  it('weighted matches the requested distribution within tolerance', () => {
    const rng = new Rng('weighted');
    const entries = [
      { value: 'common', weight: 70 },
      { value: 'rare', weight: 25 },
      { value: 'epic', weight: 5 },
    ] as const;
    const counts = new Map<string, number>();
    const n = 100000;
    for (let i = 0; i < n; i++) {
      const v = rng.weighted(entries);
      counts.set(v, (counts.get(v) ?? 0) + 1);
    }
    expect(Math.abs((counts.get('common') ?? 0) / n - 0.7)).toBeLessThan(0.01);
    expect(Math.abs((counts.get('rare') ?? 0) / n - 0.25)).toBeLessThan(0.01);
    expect(Math.abs((counts.get('epic') ?? 0) / n - 0.05)).toBeLessThan(0.01);
  });

  it('weighted never selects a zero-weight entry', () => {
    const rng = new Rng('zero-weight');
    const entries = [
      { value: 'off', weight: 0 },
      { value: 'on', weight: 1 },
      { value: 'alsoOff', weight: 0 },
    ] as const;
    for (let i = 0; i < 5000; i++) expect(rng.weighted(entries)).toBe('on');
  });

  it('weighted rejects empty input, all-zero weights and negative weights', () => {
    const rng = new Rng(1);
    expect(() => rng.weighted([])).toThrow();
    expect(() => rng.weighted([{ value: 1, weight: 0 }])).toThrow();
    expect(() => rng.weighted([{ value: 1, weight: -1 }])).toThrow();
  });
});

describe('Rng.shuffle / sample', () => {
  it('shuffle is an in-place permutation returning the same array', () => {
    const arr = Array.from({ length: 100 }, (_, i) => i);
    const result = new Rng('shuffle').shuffle(arr);
    expect(result).toBe(arr);
    expect([...arr].sort((a, b) => a - b)).toEqual(Array.from({ length: 100 }, (_, i) => i));
    expect(arr).not.toEqual(Array.from({ length: 100 }, (_, i) => i));
  });

  it('shuffle is deterministic per seed', () => {
    const mk = (): number[] => Array.from({ length: 50 }, (_, i) => i);
    expect(new Rng('s').shuffle(mk())).toEqual(new Rng('s').shuffle(mk()));
    expect(new Rng('s').shuffle(mk())).not.toEqual(new Rng('t').shuffle(mk()));
  });

  it('shuffle handles empty and single-element arrays', () => {
    const rng = new Rng(1);
    expect(rng.shuffle([])).toEqual([]);
    expect(rng.shuffle([9])).toEqual([9]);
  });

  it('sample draws without replacement and does not mutate the source', () => {
    const src = Array.from({ length: 20 }, (_, i) => i);
    const rng = new Rng('sample');
    const got = rng.sample(src, 5);
    expect(got).toHaveLength(5);
    expect(new Set(got).size).toBe(5);
    for (const v of got) expect(src).toContain(v);
    expect(src).toEqual(Array.from({ length: 20 }, (_, i) => i));
  });

  it('sample clamps n to the array length and handles degenerate n', () => {
    const rng = new Rng('sample2');
    expect(rng.sample([1, 2, 3], 99)).toHaveLength(3);
    expect(rng.sample([1, 2, 3], 0)).toEqual([]);
    expect(rng.sample([1, 2, 3], -1)).toEqual([]);
    expect(rng.sample([], 3)).toEqual([]);
  });
});

describe('hashString', () => {
  it('is stable for known inputs (FNV-1a 32-bit)', () => {
    expect(hashString('')).toBe(2166136261);
    expect(hashString('a')).toBe(3826002220);
    expect(hashString('abc')).toBe(440920331);
    expect(hashString('ABCDEF')).toBe(1430724522);
    expect(hashString('forger')).toBe(640429638);
    expect(hashString('room:1')).toBe(3058461027);
  });

  it('returns a uint32', () => {
    for (const s of ['', 'x', 'a longer string with spaces', 'é中']) {
      const h = hashString(s);
      expect(Number.isInteger(h)).toBe(true);
      expect(h).toBeGreaterThanOrEqual(0);
      expect(h).toBeLessThanOrEqual(0xffffffff);
    }
  });

  it('distributes reasonably: no collisions over 20k sequential labels', () => {
    const seen = new Set<number>();
    for (let i = 0; i < 20000; i++) seen.add(hashString(`terrain:${i}`));
    expect(seen.size).toBe(20000);
  });

  it('spreads across the full uint32 range', () => {
    const buckets = new Array<number>(8).fill(0);
    for (let i = 0; i < 8000; i++) {
      const b = Math.floor((hashString(`land:${i}`) / 0x100000000) * 8);
      buckets[b] = (buckets[b] ?? 0) + 1;
    }
    for (const c of buckets) expect(c).toBeGreaterThan(700);
  });
});
