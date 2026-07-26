import { describe, it, expect } from 'vitest';
import { SpatialHash } from './SpatialHash';
import { Rng } from './Rng';

interface Pt {
  id: string;
  x: number;
  y: number;
}

function build(points: readonly Pt[], cellSize = 64): SpatialHash<Pt> {
  const hash = new SpatialHash<Pt>(cellSize);
  for (const p of points) hash.insert(p.id, p.x, p.y, p);
  return hash;
}

const ids = (items: readonly Pt[]): string[] => items.map((p) => p.id).sort();

describe('SpatialHash construction', () => {
  it('rejects a non-positive cell size', () => {
    expect(() => new SpatialHash<Pt>(0)).toThrow();
    expect(() => new SpatialHash<Pt>(-1)).toThrow();
    expect(() => new SpatialHash<Pt>(Number.NaN)).toThrow();
  });

  it('tracks size and membership', () => {
    const hash = build([
      { id: 'a', x: 10, y: 10 },
      { id: 'b', x: 300, y: 20 },
    ]);
    expect(hash.size).toBe(2);
    expect(hash.has('a')).toBe(true);
    expect(hash.has('zzz')).toBe(false);
    hash.clear();
    expect(hash.size).toBe(0);
    expect(hash.has('a')).toBe(false);
  });

  it('treats re-insert of an existing id as an upsert', () => {
    const hash = new SpatialHash<Pt>(64);
    hash.insert('a', 10, 10, { id: 'a', x: 10, y: 10 });
    hash.insert('a', 500, 500, { id: 'a', x: 500, y: 500 });
    expect(hash.size).toBe(1);
    expect(hash.queryCircle(10, 10, 20)).toEqual([]);
    expect(ids(hash.queryCircle(500, 500, 20))).toEqual(['a']);
  });
});

describe('SpatialHash.queryRect', () => {
  it('finds items inside and excludes items outside', () => {
    const hash = build([
      { id: 'in1', x: 10, y: 10 },
      { id: 'in2', x: 90, y: 90 },
      { id: 'out', x: 500, y: 500 },
    ]);
    expect(ids(hash.queryRect(0, 0, 100, 100))).toEqual(['in1', 'in2']);
  });

  it('includes items exactly on cell boundaries', () => {
    const hash = build([
      { id: 'origin', x: 0, y: 0 },
      { id: 'edge', x: 64, y: 64 },
      { id: 'edge2', x: 128, y: 0 },
    ]);
    expect(ids(hash.queryRect(0, 0, 128, 128))).toEqual(['edge', 'edge2', 'origin']);
    expect(ids(hash.queryRect(64, 64, 0, 0))).toEqual(['edge']);
  });

  it('handles negative coordinates', () => {
    const hash = build([
      { id: 'nn', x: -100, y: -100 },
      { id: 'np', x: -10, y: 40 },
      { id: 'pp', x: 40, y: 40 },
    ]);
    expect(ids(hash.queryRect(-200, -200, 100, 100))).toEqual(['nn']);
    expect(ids(hash.queryRect(-64, 0, 128, 64))).toEqual(['np', 'pp']);
  });

  it('returns a fresh array each call', () => {
    const hash = build([{ id: 'a', x: 1, y: 1 }]);
    const a = hash.queryRect(0, 0, 10, 10);
    const b = hash.queryRect(0, 0, 10, 10);
    expect(a).not.toBe(b);
    expect(a).toEqual(b);
  });
});

describe('SpatialHash.queryCircle', () => {
  it('excludes items inside the bounding box but outside the radius', () => {
    // (70, 70) is inside the [-100..100] box around the origin but at distance ~99
    // — just inside; (75, 75) is at ~106 and must be excluded.
    const hash = build([
      { id: 'centre', x: 0, y: 0 },
      { id: 'nearCorner', x: 70, y: 70 },
      { id: 'farCorner', x: 75, y: 75 },
    ]);
    expect(ids(hash.queryCircle(0, 0, 100))).toEqual(['centre', 'nearCorner']);
  });

  it('is radius-inclusive', () => {
    const hash = build([{ id: 'exact', x: 50, y: 0 }]);
    expect(ids(hash.queryCircle(0, 0, 50))).toEqual(['exact']);
    expect(hash.queryCircle(0, 0, 49.999)).toEqual([]);
  });

  it('handles a zero and a negative radius', () => {
    const hash = build([{ id: 'a', x: 0, y: 0 }]);
    expect(ids(hash.queryCircle(0, 0, 0))).toEqual(['a']);
    expect(hash.queryCircle(0, 0, -5)).toEqual([]);
  });

  it('spans many cells when the radius is large', () => {
    const points: Pt[] = [];
    for (let i = 0; i < 40; i++) points.push({ id: `p${i}`, x: i * 32, y: i * 32 });
    const hash = build(points);
    expect(hash.queryCircle(0, 0, 10000)).toHaveLength(40);
  });
});

describe('SpatialHash.move / remove', () => {
  it('updates results when an item crosses a cell boundary', () => {
    const a: Pt = { id: 'a', x: 10, y: 10 };
    const hash = build([a]);
    hash.move('a', 500, 500);
    expect(hash.queryCircle(10, 10, 30)).toEqual([]);
    expect(ids(hash.queryCircle(500, 500, 30))).toEqual(['a']);
    expect(hash.size).toBe(1);
  });

  it('stays correct when an item moves within its own cell', () => {
    const hash = build([{ id: 'a', x: 10, y: 10 }]);
    for (let i = 0; i < 100; i++) hash.move('a', 10 + (i % 40), 10 + (i % 40));
    hash.move('a', 20, 20);
    expect(ids(hash.queryCircle(20, 20, 1))).toEqual(['a']);
    expect(hash.queryCircle(63, 63, 1)).toEqual([]);
    expect(hash.size).toBe(1);
  });

  it('moves correctly into negative cells and back', () => {
    const hash = build([{ id: 'a', x: 10, y: 10 }]);
    hash.move('a', -10, -10);
    expect(ids(hash.queryCircle(-10, -10, 5))).toEqual(['a']);
    hash.move('a', 10, 10);
    expect(ids(hash.queryCircle(10, 10, 5))).toEqual(['a']);
  });

  it('no-ops for an unknown id', () => {
    const hash = build([{ id: 'a', x: 10, y: 10 }]);
    expect(() => hash.move('ghost', 1, 1)).not.toThrow();
    expect(() => hash.remove('ghost')).not.toThrow();
    expect(hash.size).toBe(1);
  });

  it('remove takes the item out of every query path', () => {
    const hash = build([
      { id: 'a', x: 10, y: 10 },
      { id: 'b', x: 20, y: 20 },
    ]);
    hash.remove('a');
    expect(hash.size).toBe(1);
    expect(hash.has('a')).toBe(false);
    expect(ids(hash.queryRect(0, 0, 64, 64))).toEqual(['b']);
    expect(ids(hash.queryCircle(0, 0, 64))).toEqual(['b']);
    expect(hash.queryNearest(10, 10, 5)).toBeNull();
  });
});

describe('SpatialHash.queryNearest', () => {
  it('returns the true nearest across cell boundaries', () => {
    // The nearest item sits in a different cell from the query point.
    const hash = build([
      { id: 'sameCell', x: 60, y: 60 },
      { id: 'nextCell', x: 66, y: 66 },
    ]);
    expect(hash.queryNearest(65, 65, 1000)?.id).toBe('nextCell');
    expect(hash.queryNearest(59, 59, 1000)?.id).toBe('sameCell');
  });

  it('returns null when nothing is in range', () => {
    const hash = build([{ id: 'far', x: 1000, y: 1000 }]);
    expect(hash.queryNearest(0, 0, 100)).toBeNull();
    expect(new SpatialHash<Pt>(64).queryNearest(0, 0, 100)).toBeNull();
    expect(hash.queryNearest(0, 0, -1)).toBeNull();
  });

  it('respects maxRadius inclusively', () => {
    const hash = build([{ id: 'edge', x: 300, y: 0 }]);
    expect(hash.queryNearest(0, 0, 300)?.id).toBe('edge');
    expect(hash.queryNearest(0, 0, 299)).toBeNull();
  });

  it('agrees with a brute-force nearest over random data', () => {
    const rng = new Rng('nearest');
    const points: Pt[] = [];
    for (let i = 0; i < 400; i++) {
      points.push({ id: `p${i}`, x: rng.range(-800, 800), y: rng.range(-800, 800) });
    }
    const hash = build(points, 50);

    for (let q = 0; q < 200; q++) {
      const qx = rng.range(-900, 900);
      const qy = rng.range(-900, 900);
      const maxR = 250;
      const got = hash.queryNearest(qx, qy, maxR);

      let bestD2 = maxR * maxR;
      let expected: Pt | null = null;
      for (const p of points) {
        const d2 = (p.x - qx) ** 2 + (p.y - qy) ** 2;
        if (d2 <= bestD2) {
          bestD2 = d2;
          expected = p;
        }
      }
      if (expected === null) {
        expect(got).toBeNull();
      } else {
        expect(got).not.toBeNull();
        const gotD2 = got === null ? Infinity : (got.x - qx) ** 2 + (got.y - qy) ** 2;
        expect(gotD2).toBeCloseTo(bestD2, 6);
      }
    }
  });
});

describe('SpatialHash stress', () => {
  it('queryCircle matches a brute-force scan over 5000 items', () => {
    const rng = new Rng('stress');
    const points: Pt[] = [];
    for (let i = 0; i < 5000; i++) {
      points.push({ id: `p${i}`, x: rng.range(-2000, 2000), y: rng.range(-2000, 2000) });
    }
    const hash = build(points);
    expect(hash.size).toBe(5000);

    for (let q = 0; q < 40; q++) {
      const cx = rng.range(-2100, 2100);
      const cy = rng.range(-2100, 2100);
      const r = rng.range(10, 400);
      const brute = points.filter((p) => (p.x - cx) ** 2 + (p.y - cy) ** 2 <= r * r);
      expect(ids(hash.queryCircle(cx, cy, r))).toEqual(ids(brute));
    }
  });

  it('survives bulk moves and removes without leaking entries', () => {
    const rng = new Rng('bulk');
    const hash = new SpatialHash<Pt>(64);
    const points: Pt[] = [];
    for (let i = 0; i < 1000; i++) {
      const p = { id: `p${i}`, x: rng.range(0, 1000), y: rng.range(0, 1000) };
      points.push(p);
      hash.insert(p.id, p.x, p.y, p);
    }
    for (const p of points) {
      p.x = rng.range(-1000, 1000);
      p.y = rng.range(-1000, 1000);
      hash.move(p.id, p.x, p.y);
    }
    for (let i = 0; i < 1000; i += 2) hash.remove(`p${i}`);
    expect(hash.size).toBe(500);

    const survivors = points.filter((_, i) => i % 2 === 1);
    expect(ids(hash.queryCircle(0, 0, 100000))).toEqual(ids(survivors));
  });
});

describe('SpatialHash.forEachInCircle', () => {
  it('visits exactly the same set as queryCircle', () => {
    const rng = new Rng('foreach');
    const points: Pt[] = [];
    for (let i = 0; i < 800; i++) {
      points.push({ id: `p${i}`, x: rng.range(-500, 500), y: rng.range(-500, 500) });
    }
    const hash = build(points);

    for (let q = 0; q < 25; q++) {
      const cx = rng.range(-500, 500);
      const cy = rng.range(-500, 500);
      const r = rng.range(5, 200);
      const seen: Pt[] = [];
      hash.forEachInCircle(cx, cy, r, (p) => seen.push(p));
      expect(ids(seen)).toEqual(ids(hash.queryCircle(cx, cy, r)));
    }
  });

  it('lets the callback remove the item it was handed', () => {
    const points: Pt[] = [];
    for (let i = 0; i < 20; i++) points.push({ id: `p${i}`, x: i * 5, y: 0 });
    const hash = build(points);

    let visited = 0;
    hash.forEachInCircle(0, 0, 1000, (p) => {
      visited++;
      hash.remove(p.id);
    });
    expect(visited).toBe(20);
    expect(hash.size).toBe(0);
  });

  it('supports nested calls without corrupting the outer iteration', () => {
    const points: Pt[] = [];
    for (let i = 0; i < 10; i++) points.push({ id: `p${i}`, x: i * 10, y: 0 });
    const hash = build(points);

    const outer: string[] = [];
    let innerTotal = 0;
    hash.forEachInCircle(0, 0, 1000, (p) => {
      outer.push(p.id);
      hash.forEachInCircle(p.x, 0, 5, () => {
        innerTotal++;
      });
    });
    expect(outer.sort()).toEqual(ids(points));
    expect(innerTotal).toBe(10);
  });

  it('does nothing when the circle is empty', () => {
    const hash = build([{ id: 'a', x: 1000, y: 1000 }]);
    let calls = 0;
    hash.forEachInCircle(0, 0, 10, () => {
      calls++;
    });
    expect(calls).toBe(0);
  });
});
