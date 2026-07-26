import { describe, it, expect, vi, afterEach } from 'vitest';
import { ObjectPool, TrackedPool } from './ObjectPool';

interface Particle {
  serial: number;
  alive: boolean;
  x: number;
}

let serial = 0;

function makePool(maxSize?: number, initialSize?: number): ObjectPool<Particle> {
  return new ObjectPool<Particle>({
    create: () => ({ serial: serial++, alive: true, x: 0 }),
    reset: (p) => {
      p.alive = false;
      p.x = 0;
    },
    ...(maxSize === undefined ? {} : { maxSize }),
    ...(initialSize === undefined ? {} : { initialSize }),
  });
}

function makeTracked(): TrackedPool<Particle> {
  return new TrackedPool<Particle>({
    create: () => ({ serial: serial++, alive: true, x: 0 }),
    reset: (p) => {
      p.alive = false;
      p.x = 0;
    },
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ObjectPool lifecycle', () => {
  it('creates on demand', () => {
    const pool = makePool();
    expect(pool.totalCreated).toBe(0);
    const a = pool.acquire();
    const b = pool.acquire();
    expect(a).not.toBe(b);
    expect(pool.totalCreated).toBe(2);
    expect(pool.activeCount).toBe(2);
    expect(pool.freeCount).toBe(0);
  });

  it('reuses a released item instead of creating a new one', () => {
    const pool = makePool();
    const a = pool.acquire();
    pool.release(a);
    const b = pool.acquire();
    expect(b).toBe(a);
    expect(pool.totalCreated).toBe(1);
  });

  it('pre-creates initialSize items without marking them active', () => {
    const pool = makePool(undefined, 8);
    expect(pool.totalCreated).toBe(8);
    expect(pool.freeCount).toBe(8);
    expect(pool.activeCount).toBe(0);
    pool.acquire();
    expect(pool.totalCreated).toBe(8);
    expect(pool.freeCount).toBe(7);
  });

  it('does not pre-create beyond maxSize', () => {
    const pool = makePool(3, 10);
    expect(pool.freeCount).toBe(3);
    expect(pool.totalCreated).toBe(3);
  });

  it('resets items on release, so they are neutral before reuse', () => {
    const pool = makePool();
    const a = pool.acquire();
    a.alive = true;
    a.x = 42;
    pool.release(a);
    expect(a.alive).toBe(false);
    expect(a.x).toBe(0);
    const b = pool.acquire();
    expect(b).toBe(a);
    expect(b.x).toBe(0);
  });

  it('keeps counts accurate through mixed traffic', () => {
    const pool = makePool();
    const items = [pool.acquire(), pool.acquire(), pool.acquire(), pool.acquire()];
    expect(pool.activeCount).toBe(4);
    pool.release(items[1] as Particle);
    pool.release(items[3] as Particle);
    expect(pool.activeCount).toBe(2);
    expect(pool.freeCount).toBe(2);
    pool.acquire();
    expect(pool.activeCount).toBe(3);
    expect(pool.freeCount).toBe(1);
    expect(pool.totalCreated).toBe(4);
  });
});

describe('ObjectPool safety', () => {
  it('warns and no-ops on double release', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const pool = makePool();
    const a = pool.acquire();
    pool.release(a);
    pool.release(a);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(pool.freeCount).toBe(1);
    expect(pool.activeCount).toBe(0);
  });

  it('warns on releasing a foreign item', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const pool = makePool();
    pool.release({ serial: -1, alive: true, x: 0 });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(pool.freeCount).toBe(0);
  });

  it('does not hand the same item to two owners after a double release', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const pool = makePool();
    const a = pool.acquire();
    pool.release(a);
    pool.release(a);
    const x = pool.acquire();
    const y = pool.acquire();
    expect(x).not.toBe(y);
  });

  it('discards past maxSize rather than growing unboundedly', () => {
    const pool = makePool(2);
    const items = [pool.acquire(), pool.acquire(), pool.acquire(), pool.acquire(), pool.acquire()];
    for (const it of items) pool.release(it);
    expect(pool.freeCount).toBe(2);
    expect(pool.activeCount).toBe(0);
    expect(pool.totalCreated).toBe(5);
  });

  it('releaseAll frees every active item', () => {
    const pool = makePool();
    for (let i = 0; i < 10; i++) pool.acquire();
    pool.releaseAll();
    expect(pool.activeCount).toBe(0);
    expect(pool.freeCount).toBe(10);
    // Idempotent, and does not warn on a second call.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    pool.releaseAll();
    expect(warn).not.toHaveBeenCalled();
    expect(pool.activeCount).toBe(0);
  });
});

describe('TrackedPool.forEachActive', () => {
  it('sees exactly the acquired set', () => {
    const pool = makeTracked();
    const acquired = new Set<Particle>();
    for (let i = 0; i < 5; i++) acquired.add(pool.acquire());

    const seen = new Set<Particle>();
    pool.forEachActive((p) => seen.add(p));
    expect(seen).toEqual(acquired);
  });

  it('stops reporting released items', () => {
    const pool = makeTracked();
    const a = pool.acquire();
    const b = pool.acquire();
    pool.release(a);

    const seen: Particle[] = [];
    pool.forEachActive((p) => seen.push(p));
    expect(seen).toEqual([b]);
  });

  it('allows the callback to release the item it was handed', () => {
    // Documented semantics: releasing the current item is safe because
    // swap-remove only moves an already-visited tail item.
    const pool = makeTracked();
    const acquired: Particle[] = [];
    for (let i = 0; i < 20; i++) acquired.push(pool.acquire());

    const seen: Particle[] = [];
    pool.forEachActive((p) => {
      seen.push(p);
      pool.release(p);
    });
    expect(seen).toHaveLength(20);
    expect(new Set(seen)).toEqual(new Set(acquired));
    expect(pool.activeCount).toBe(0);
  });

  it('releases only expired items and keeps the rest visible', () => {
    const pool = makeTracked();
    for (let i = 0; i < 10; i++) {
      const p = pool.acquire();
      p.x = i;
      p.alive = i % 2 === 0;
    }
    const expired: Particle[] = [];
    pool.forEachActive((p) => {
      if (!p.alive) expired.push(p);
    });
    for (const p of expired) pool.release(p);

    expect(pool.activeCount).toBe(5);
    const remaining: number[] = [];
    pool.forEachActive((p) => remaining.push(p.x));
    expect(remaining.sort((l, r) => l - r)).toEqual([0, 2, 4, 6, 8]);
  });

  it('visits nothing when the pool is empty and after releaseAll', () => {
    const pool = makeTracked();
    let calls = 0;
    pool.forEachActive(() => calls++);
    expect(calls).toBe(0);

    for (let i = 0; i < 4; i++) pool.acquire();
    pool.releaseAll();
    pool.forEachActive(() => calls++);
    expect(calls).toBe(0);
    expect(pool.freeCount).toBe(4);
  });

  it('reuses tracked items correctly across acquire/release cycles', () => {
    const pool = makeTracked();
    for (let cycle = 0; cycle < 5; cycle++) {
      const batch = [pool.acquire(), pool.acquire(), pool.acquire()];
      let count = 0;
      pool.forEachActive(() => count++);
      expect(count).toBe(3);
      for (const p of batch) pool.release(p);
      expect(pool.activeCount).toBe(0);
    }
    expect(pool.totalCreated).toBe(3);
  });
});
