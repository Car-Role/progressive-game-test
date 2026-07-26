/**
 * Uniform-grid spatial index. FROZEN after Wave 0.
 *
 * Three hot consumers share this structure: enemy AI target search, tower and
 * ballista target search, and resource lookup around the player. All three run
 * per-tick over thousands of entities, and an O(n^2) all-pairs scan is the
 * documented performance failure mode of the game this project is modelled on.
 *
 * A uniform grid rather than a quadtree because entity distribution here is
 * roughly even across a fixed-size world and the update pattern is
 * move-heavy: a grid's `move` is O(1) and, for the common case of an entity
 * staying inside its cell, free. Quadtrees win on wildly clustered, mostly
 * static data, which is the opposite of this workload.
 *
 * Cell keys are `"cx:cy"` strings. A packed integer key would be faster but
 * either bounds the world or hashes distinct cells onto one bucket, and the
 * latter needs de-duplication in every query. Distinct cells getting distinct
 * keys keeps the query paths straight-line.
 */

interface Entry<T> {
  x: number;
  y: number;
  /** Cell key the entry is currently filed under; lets `move` skip the common case. */
  cell: string;
  item: T;
}

/** 64 world px = 4 tiles: large enough that most queries touch few cells,
 *  small enough that a cell rarely holds more than a handful of entities. */
const DEFAULT_CELL_SIZE = 64;

export class SpatialHash<T> {
  private readonly cellSize: number;
  private readonly entries = new Map<string, Entry<T>>();
  private readonly cells = new Map<string, Map<string, T>>();

  /** Scratch buffer for the allocation-free `forEachInCircle` path. */
  private readonly scratch: T[] = [];
  private scratchBusy = false;

  constructor(cellSize: number = DEFAULT_CELL_SIZE) {
    if (!(cellSize > 0) || !Number.isFinite(cellSize)) {
      throw new Error(`SpatialHash: cellSize must be a positive finite number, got ${cellSize}`);
    }
    this.cellSize = cellSize;
  }

  get size(): number {
    return this.entries.size;
  }

  private keyOf(cx: number, cy: number): string {
    return `${cx}:${cy}`;
  }

  /** Grid index along either axis. `Math.floor` (not `| 0`) so negative world
   *  coordinates map to the cell below rather than truncating toward zero. */
  private cellIndex(v: number): number {
    return Math.floor(v / this.cellSize);
  }

  /** Re-inserting an existing id replaces it, so callers may treat `insert` as upsert. */
  insert(id: string, x: number, y: number, item: T): void {
    const existing = this.entries.get(id);
    if (existing !== undefined) this.detach(id, existing.cell);

    const cell = this.keyOf(this.cellIndex(x), this.cellIndex(y));
    this.entries.set(id, { x, y, cell, item });
    this.attach(id, cell, item);
  }

  /** No-ops when the id is unknown; positions arriving for removed entities is
   *  normal in a system that processes a queued command after a death. */
  move(id: string, x: number, y: number): void {
    const entry = this.entries.get(id);
    if (entry === undefined) return;

    entry.x = x;
    entry.y = y;

    const cell = this.keyOf(this.cellIndex(x), this.cellIndex(y));
    if (cell === entry.cell) return;

    this.detach(id, entry.cell);
    entry.cell = cell;
    this.attach(id, cell, entry.item);
  }

  remove(id: string): void {
    const entry = this.entries.get(id);
    if (entry === undefined) return;
    this.detach(id, entry.cell);
    this.entries.delete(id);
  }

  has(id: string): boolean {
    return this.entries.has(id);
  }

  clear(): void {
    this.entries.clear();
    this.cells.clear();
    this.scratch.length = 0;
  }

  private attach(id: string, cell: string, item: T): void {
    let bucket = this.cells.get(cell);
    if (bucket === undefined) {
      bucket = new Map<string, T>();
      this.cells.set(cell, bucket);
    }
    bucket.set(id, item);
  }

  private detach(id: string, cell: string): void {
    const bucket = this.cells.get(cell);
    if (bucket === undefined) return;
    bucket.delete(id);
    if (bucket.size === 0) this.cells.delete(cell);
  }

  /**
   * Items whose position lies within the rectangle, bounds inclusive.
   *
   * The returned array is freshly allocated and owned by the caller; it is safe
   * to retain. (Contrast `forEachInCircle`, which lends a shared buffer.)
   */
  queryRect(x: number, y: number, w: number, h: number): T[] {
    const out: T[] = [];
    const x1 = x + w;
    const y1 = y + h;
    const cx0 = this.cellIndex(x);
    const cx1 = this.cellIndex(x1);
    const cy0 = this.cellIndex(y);
    const cy1 = this.cellIndex(y1);

    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cy = cy0; cy <= cy1; cy++) {
        const bucket = this.cells.get(this.keyOf(cx, cy));
        if (bucket === undefined) continue;
        for (const id of bucket.keys()) {
          const e = this.entries.get(id);
          if (e === undefined) continue;
          if (e.x >= x && e.x <= x1 && e.y >= y && e.y <= y1) out.push(e.item);
        }
      }
    }
    return out;
  }

  /**
   * Items within `r` of the centre, radius inclusive. The bounding cells are
   * only a candidate filter — every candidate gets a real squared-distance
   * test, so corners of the bounding box are correctly excluded.
   *
   * The returned array is freshly allocated and owned by the caller.
   */
  queryCircle(cx: number, cy: number, r: number): T[] {
    const out: T[] = [];
    this.collectCircle(cx, cy, r, out);
    return out;
  }

  /** Fills `out[0..n)` and returns n. `out` is not truncated. */
  private collectCircle(cx: number, cy: number, r: number, out: T[]): number {
    let n = 0;
    if (!(r >= 0)) return n;
    const r2 = r * r;
    const gx0 = this.cellIndex(cx - r);
    const gx1 = this.cellIndex(cx + r);
    const gy0 = this.cellIndex(cy - r);
    const gy1 = this.cellIndex(cy + r);

    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gy = gy0; gy <= gy1; gy++) {
        const bucket = this.cells.get(this.keyOf(gx, gy));
        if (bucket === undefined) continue;
        for (const id of bucket.keys()) {
          const e = this.entries.get(id);
          if (e === undefined) continue;
          const dx = e.x - cx;
          const dy = e.y - cy;
          if (dx * dx + dy * dy <= r2) out[n++] = e.item;
        }
      }
    }
    return n;
  }

  /**
   * Nearest item within `maxRadius`, or null.
   *
   * Expanding-ring search: rings of cells at increasing Chebyshev distance are
   * scanned until a hit is closer than the closest point any unscanned ring
   * could contain. This is what keeps "find me a target" O(local density)
   * rather than O(entities) — the whole reason this class exists.
   */
  queryNearest(x: number, y: number, maxRadius: number): T | null {
    if (!(maxRadius >= 0)) return null;

    const cs = this.cellSize;
    const c0x = this.cellIndex(x);
    const c0y = this.cellIndex(y);
    const maxRing = Math.ceil(maxRadius / cs);

    this.nearBest = null;
    this.nearBestD2 = maxRadius * maxRadius;

    for (let ring = 0; ring <= maxRing; ring++) {
      if (ring === 0) {
        this.scanNearest(c0x, c0y, x, y);
      } else {
        for (let gx = c0x - ring; gx <= c0x + ring; gx++) {
          this.scanNearest(gx, c0y - ring, x, y);
          this.scanNearest(gx, c0y + ring, x, y);
        }
        for (let gy = c0y - ring + 1; gy <= c0y + ring - 1; gy++) {
          this.scanNearest(c0x - ring, gy, x, y);
          this.scanNearest(c0x + ring, gy, x, y);
        }
      }

      // Any cell beyond this ring is separated from (x, y) by at least `ring`
      // whole cells, so a hit inside that bound cannot be beaten.
      if (this.nearBest !== null) {
        const guaranteed = ring * cs;
        if (this.nearBestD2 <= guaranteed * guaranteed) break;
      }
    }

    const found = this.nearBest;
    // Do not let the index pin a dead entity alive between queries.
    this.nearBest = null;
    return found;
  }

  /** `queryNearest` accumulator. Instance fields rather than closure captures so
   *  the ring loop allocates nothing. Valid only during a `queryNearest` call. */
  private nearBest: T | null = null;
  private nearBestD2 = 0;

  private scanNearest(gx: number, gy: number, x: number, y: number): void {
    const bucket = this.cells.get(this.keyOf(gx, gy));
    if (bucket === undefined) return;
    for (const id of bucket.keys()) {
      const e = this.entries.get(id);
      if (e === undefined) continue;
      const dx = e.x - x;
      const dy = e.y - y;
      const d2 = dx * dx + dy * dy;
      if (d2 <= this.nearBestD2) {
        this.nearBestD2 = d2;
        this.nearBest = e.item;
      }
    }
  }

  /**
   * Allocation-free `queryCircle`. The AI system calls this once per enemy per
   * tick, so the per-call array `queryCircle` returns would dominate GC.
   *
   * Candidates are snapshotted into a shared scratch buffer before `fn` runs,
   * which means `fn` may safely `remove` or `move` entities — including the one
   * it was handed. The buffer is lent, not given: `fn` must not retain the
   * items array (it never sees it) and must not assume the visit set reflects
   * mutations it performs. A nested `forEachInCircle` falls back to a temporary
   * array rather than corrupting the outer iteration.
   */
  forEachInCircle(cx: number, cy: number, r: number, fn: (item: T) => void): void {
    const reentrant = this.scratchBusy;
    const buf = reentrant ? [] : this.scratch;
    if (!reentrant) this.scratchBusy = true;
    try {
      const n = this.collectCircle(cx, cy, r, buf);
      for (let i = 0; i < n; i++) {
        const item = buf[i];
        if (item !== undefined) fn(item);
      }
    } finally {
      if (!reentrant) {
        this.scratchBusy = false;
        // Drop references so pooled/removed entities are not kept alive.
        this.scratch.length = 0;
      }
    }
  }
}
