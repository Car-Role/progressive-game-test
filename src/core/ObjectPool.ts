/**
 * Generic object pooling. FROZEN after Wave 0.
 *
 * Projectiles, particles, floating damage text and enemies all churn at frame
 * rate. Retrofitting pooling later is not a change but a rewrite: every call
 * site that constructs an object has to become an `acquire`, every disposal has
 * to become a `release`, and every object needs a `reset` that is correct — so
 * the abstraction goes in at Wave 0 even before there is anything to pool.
 *
 * The pool deliberately knows nothing about Phaser. `create` and `reset` are
 * supplied by the caller, which keeps this file inside the headless simulation
 * boundary and unit-testable without a renderer.
 */

export interface ObjectPoolOptions<T> {
  /** Called only when the free list is empty. */
  create: () => T;
  /**
   * Return the item to a neutral state. Called on `release`, not on `acquire`,
   * so that references the item holds are dropped as soon as it dies rather
   * than being kept alive until the next `acquire` — and so `acquire` on a hot
   * frame is a single array pop.
   */
  reset: (item: T) => void;
  /** Items to pre-create so the first burst does not allocate. Default 0. */
  initialSize?: number;
  /** Upper bound on retained free items. Default 1024. */
  maxSize?: number;
}

const DEFAULT_MAX_SIZE = 1024;

export class ObjectPool<T> {
  private readonly createFn: () => T;
  private readonly resetFn: (item: T) => void;
  private readonly maxSize: number;
  private readonly free: T[] = [];
  private readonly active = new Set<T>();
  private created = 0;

  constructor(options: ObjectPoolOptions<T>) {
    this.createFn = options.create;
    this.resetFn = options.reset;
    this.maxSize = options.maxSize ?? DEFAULT_MAX_SIZE;

    const initial = options.initialSize ?? 0;
    for (let i = 0; i < initial; i++) {
      if (this.free.length >= this.maxSize) break;
      this.free.push(this.instantiate());
    }
  }

  private instantiate(): T {
    this.created++;
    return this.createFn();
  }

  get activeCount(): number {
    return this.active.size;
  }

  get freeCount(): number {
    return this.free.length;
  }

  /** Total `create()` calls over the pool's lifetime. A number that keeps
   *  climbing during steady-state play means something is never released. */
  get totalCreated(): number {
    return this.created;
  }

  acquire(): T {
    const pooled = this.free.pop();
    const item = pooled === undefined ? this.instantiate() : pooled;
    this.active.add(item);
    this.onAcquired(item);
    return item;
  }

  /**
   * Return an item to the pool.
   *
   * Double-release warns rather than silently no-oping. A silent no-op is the
   * more forgiving choice, but the bug it hides is the worst one pooling
   * produces: the same object handed to two owners, which manifests later as a
   * projectile teleporting or a particle inheriting another's lifetime. The
   * warning names the failure at the point it happens and still keeps the pool
   * consistent, so a shipped build misbehaves no worse than without pooling.
   *
   * Releasing an item the pool never issued is treated the same way.
   */
  release(item: T): void {
    if (!this.active.delete(item)) {
      console.warn('ObjectPool.release: item is not active (double release or foreign item)');
      return;
    }
    this.onReleased(item);
    this.resetFn(item);
    // Past maxSize the item is discarded rather than retained. Growing without
    // bound would turn a one-off spike into a permanent memory floor.
    if (this.free.length < this.maxSize) this.free.push(item);
  }

  releaseAll(): void {
    if (this.active.size === 0) return;
    // Snapshot: `release` mutates `active`. This path is level-teardown, not
    // per-frame, so the copy is not worth avoiding.
    const items = Array.from(this.active);
    for (const item of items) this.release(item);
  }

  /** Subclass hook, invoked after the item joins the active set. */
  protected onAcquired(_item: T): void {
    /* no-op */
  }

  /** Subclass hook, invoked after the item leaves the active set and before
   *  `reset` runs. */
  protected onReleased(_item: T): void {
    /* no-op */
  }
}

/**
 * A pool that can enumerate its live items without allocating.
 *
 * The render layer walks every live particle each frame to copy simulation
 * positions onto sprites. Iterating the base pool's `Set` would allocate an
 * iterator per frame, so this subclass maintains a dense array alongside it,
 * with an index map so removal stays O(1) (swap-remove with the tail).
 */
export class TrackedPool<T> extends ObjectPool<T> {
  private readonly list: T[] = [];
  private readonly slot = new Map<T, number>();

  protected override onAcquired(item: T): void {
    this.slot.set(item, this.list.length);
    this.list.push(item);
  }

  protected override onReleased(item: T): void {
    const index = this.slot.get(item);
    if (index === undefined) return;
    const last = this.list.length - 1;
    const tail = this.list[last];
    if (tail !== undefined && index !== last) {
      this.list[index] = tail;
      this.slot.set(tail, index);
    }
    this.list.length = last;
    this.slot.delete(item);
  }

  /**
   * Visit every active item. Allocation-free: no iterator, no snapshot.
   *
   * Iteration runs from the tail down, which makes the one mutation the render
   * and lifetime code actually needs safe: `fn` may `release` the item it was
   * just handed (the expired-particle case), because swap-remove only ever
   * moves an already-visited tail item into the vacated slot.
   *
   * Releasing *other* items from inside `fn` is not supported — a tail item
   * moved into a lower slot can be visited twice. Collect those and release
   * them after the walk.
   */
  forEachActive(fn: (item: T) => void): void {
    for (let i = this.list.length - 1; i >= 0; i--) {
      const item = this.list[i];
      if (item === undefined) continue;
      fn(item);
    }
  }
}
