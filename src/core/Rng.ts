/**
 * Deterministic, serializable pseudo-random generator. FROZEN after Wave 0.
 *
 * The multiplayer design rests on this file: a room code hashes to a seed, the
 * seed generates the world, and every peer therefore derives byte-identical
 * initial state without any of it crossing the wire. If this generator drifts
 * — between engines, between sessions, or across a save/load — peers desync in
 * a way that is nearly impossible to diagnose from a bug report.
 *
 * Algorithm: xoshiro128** (not SplitMix64).
 *
 * SplitMix64 is the more common recommendation, but it is a 64-bit algorithm
 * and JavaScript has no exact 64-bit integer arithmetic outside `BigInt`.
 * Emulating it with hi/lo word pairs is where reimplementations go wrong, and
 * `BigInt` is both slow and awkward to keep out of serialized state.
 * xoshiro128** is natively 32-bit: every operation is an xor, a shift, or a
 * `Math.imul`, all of which are exactly specified over uint32 by ECMAScript.
 * There is no floating-point value anywhere in the state, so there is nothing
 * that can round differently on another engine. Its 2^128-1 period and
 * statistical quality are far beyond what worldgen and loot rolls require.
 *
 * SplitMix32 is still used, but only as the seeding mixer — expanding one seed
 * word into four state words, which is exactly what a splittable mixer is for.
 */

import { assert } from './types';

/**
 * Serialized generator state.
 *
 * Declared as a `type` (not an `interface`) so it gains an implicit index
 * signature and therefore satisfies `AssertJson`. RNG state is stored inside
 * game state, which passes through one serializer shared by saves,
 * host-migration snapshots and reconnect; anything non-JSON here breaks all
 * three at once.
 */
export type RngState = {
  /** State format version. Bump only alongside a migration. */
  readonly v: 1;
  readonly s0: number;
  readonly s1: number;
  readonly s2: number;
  readonly s3: number;
};

/** 1 / 2^32. Multiplying is exact here, unlike dividing by a non-power-of-two. */
const INV_2_32 = 2.3283064365386963e-10;

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

/**
 * FNV-1a, 32-bit. Chosen over xxhash32 because room codes and stream labels are
 * short strings where FNV-1a's avalanche is adequate, and its implementation is
 * small enough to audit at a glance — which matters because
 * `seedFromRoomCode` pins this function's output forever.
 *
 * Operates on UTF-16 code units, so the result is stable for the ASCII inputs
 * this project hashes and still total for arbitrary strings.
 */
export function hashString(s: string): number {
  let h = FNV_OFFSET;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, FNV_PRIME);
  }
  return h >>> 0;
}

/** SplitMix32 finalizer: one seed word in, one well-distributed word out. */
function mix32(input: number): number {
  let z = (input + 0x9e3779b9) | 0;
  z ^= z >>> 16;
  z = Math.imul(z, 0x21f0aaad);
  z ^= z >>> 15;
  z = Math.imul(z, 0x735a2d97);
  z ^= z >>> 15;
  return z >>> 0;
}

function rotl(x: number, k: number): number {
  return ((x << k) | (x >>> (32 - k))) >>> 0;
}

export class Rng {
  private s0 = 0;
  private s1 = 0;
  private s2 = 0;
  private s3 = 0;

  /**
   * Integer seeds are used as-is (mod 2^32); non-integers and strings are
   * hashed, so `new Rng('cave')` and `new Rng(0.5)` are both well defined
   * rather than silently collapsing to 0.
   */
  constructor(seed: number | string) {
    const word =
      typeof seed === 'string'
        ? hashString(seed)
        : Number.isInteger(seed)
          ? seed >>> 0
          : hashString(String(seed));
    this.seedFromWord(word);
  }

  private seedFromWord(word: number): void {
    const a = mix32(word);
    const b = mix32(a);
    const c = mix32(b);
    const d = mix32(c);
    this.setState(a, b, c, d);
  }

  /** An all-zero state is a fixed point of xoshiro; substitute a live state. */
  private setState(a: number, b: number, c: number, d: number): void {
    if (((a | b | c | d) >>> 0) === 0) {
      this.s0 = 0x9e3779b9;
      this.s1 = 0x243f6a88;
      this.s2 = 0xb7e15162;
      this.s3 = 0x85ebca6b;
      return;
    }
    this.s0 = a >>> 0;
    this.s1 = b >>> 0;
    this.s2 = c >>> 0;
    this.s3 = d >>> 0;
  }

  /** Next raw uint32. Every other method is defined in terms of this one. */
  next(): number {
    const result = Math.imul(rotl(Math.imul(this.s1, 5) >>> 0, 7), 9) >>> 0;

    const t = (this.s1 << 9) >>> 0;
    this.s2 = (this.s2 ^ this.s0) >>> 0;
    this.s3 = (this.s3 ^ this.s1) >>> 0;
    this.s1 = (this.s1 ^ this.s2) >>> 0;
    this.s0 = (this.s0 ^ this.s3) >>> 0;
    this.s2 = (this.s2 ^ t) >>> 0;
    this.s3 = rotl(this.s3, 11);

    return result;
  }

  /** Uniform in [0, 1). */
  float(): number {
    return this.next() * INV_2_32;
  }

  /**
   * Uniform integer in [minInclusive, maxExclusive).
   *
   * Throws on a degenerate or non-integer range rather than clamping: the
   * common caller is `int(0, arr.length)`, where a silent 0 on an empty array
   * would produce an out-of-bounds index far from the real mistake.
   */
  int(minInclusive: number, maxExclusive: number): number {
    assert(Number.isInteger(minInclusive), `Rng.int: min must be an integer, got ${minInclusive}`);
    assert(Number.isInteger(maxExclusive), `Rng.int: max must be an integer, got ${maxExclusive}`);
    assert(maxExclusive > minInclusive, `Rng.int: empty range [${minInclusive}, ${maxExclusive})`);
    return minInclusive + Math.floor(this.float() * (maxExclusive - minInclusive));
  }

  /** Uniform float in [min, max). */
  range(min: number, max: number): number {
    return min + this.float() * (max - min);
  }

  /** True with probability `p`. `p <= 0` is never, `p >= 1` is always. */
  bool(p = 0.5): boolean {
    return this.float() < p;
  }

  pick<T>(arr: readonly T[]): T {
    assert(arr.length > 0, 'Rng.pick: empty array');
    const item = arr[this.int(0, arr.length)];
    assert(item !== undefined, 'Rng.pick: sparse array');
    return item;
  }

  /**
   * Weighted choice. Zero-weight entries are never selected, which lets data
   * tables disable a drop by setting its weight to 0 instead of editing the
   * table shape. Negative weights are a data error and throw.
   */
  weighted<T>(entries: readonly { value: T; weight: number }[]): T {
    assert(entries.length > 0, 'Rng.weighted: no entries');
    let total = 0;
    for (const e of entries) {
      assert(e.weight >= 0 && Number.isFinite(e.weight), `Rng.weighted: bad weight ${e.weight}`);
      total += e.weight;
    }
    assert(total > 0, 'Rng.weighted: total weight is 0');

    const r = this.float() * total;
    let acc = 0;
    for (const e of entries) {
      acc += e.weight;
      if (r < acc) return e.value;
    }
    // Only reachable via floating-point summation error; fall back to the last
    // entry that could actually be selected.
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i];
      if (e !== undefined && e.weight > 0) return e.value;
    }
    throw new Error('Rng.weighted: unreachable');
  }

  /** In-place Fisher-Yates. Returns the same array for call chaining. */
  shuffle<T>(arr: T[]): T[] {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = this.int(0, i + 1);
      const a = arr[i] as T;
      const b = arr[j] as T;
      arr[i] = b;
      arr[j] = a;
    }
    return arr;
  }

  /**
   * `n` distinct elements (by position) in random order. `n` is clamped to the
   * array length, so `sample(arr, 99)` is a full shuffled copy rather than an
   * error — callers routinely ask for more than a small pool can supply.
   */
  sample<T>(arr: readonly T[], n: number): T[] {
    if (n <= 0 || arr.length === 0) return [];
    const copy = arr.slice();
    const take = Math.min(Math.floor(n), copy.length);
    for (let i = 0; i < take; i++) {
      const j = this.int(i, copy.length);
      const a = copy[i] as T;
      const b = copy[j] as T;
      copy[i] = b;
      copy[j] = a;
    }
    copy.length = take;
    return copy;
  }

  serialize(): RngState {
    return { v: 1, s0: this.s0, s1: this.s1, s2: this.s2, s3: this.s3 };
  }

  static deserialize(s: RngState): Rng {
    const r = new Rng(0);
    r.setState(s.s0, s.s1, s.s2, s.s3);
    return r;
  }

  clone(): Rng {
    return Rng.deserialize(this.serialize());
  }

  /**
   * Derive an independent named substream without advancing this generator.
   *
   * Worldgen is composed of many independent rolls (`fork('terrain:24')`,
   * `fork('loot:24')`). If they shared one stream, adding a single extra roll
   * to terrain generation would shift every later loot roll in the world, so a
   * cosmetic change to one subsystem would silently rewrite unrelated content
   * for the same seed. Forking makes each subsystem's stream a pure function of
   * (parent state, label).
   */
  fork(label: string): Rng {
    const h = hashString(label);
    const a = mix32(this.s0 ^ h);
    const b = mix32(this.s1 ^ a);
    const c = mix32(this.s2 ^ b);
    const d = mix32(this.s3 ^ c);
    const child = new Rng(0);
    child.setState(a, b, c, d);
    return child;
  }
}
