/**
 * The puzzle verifier engine.
 *
 * Nineteen environmental puzzles — colour matching, number sequences, binary
 * galaxies, lights-out grids, bell orders, night-only obelisks, hidden chests,
 * ice blocks, riddle pedestals — look like nineteen bespoke minigames. Modelled
 * as data over six verifier kinds they are nineteen table entries and zero
 * classes, and a twentieth puzzle costs one entry and no code.
 *
 * Everything here is a pure function of `(verifier, progress, input)`. Progress
 * is an opaque `number[]` in world state, interpreted only by its own verifier,
 * which is why one command and one system serve all of them.
 *
 * ROBUSTNESS: `progress` and `input` arrive from a peer over the network. A
 * malformed array must be rejected, never trusted and never thrown on — a throw
 * inside command handling aborts the rest of the host's tick, which is a remote
 * denial of service. Every entry point validates before it computes and returns
 * `{ status: 'invalid' }` on anything it cannot make sense of.
 */

import type { Verifier } from '../../data/schema/content';
import type { Condition } from '../../data/schema/effects';
import { assertNever } from '../../core/types';

export type PuzzleOutcome =
  | { readonly status: 'progress'; readonly next: number[]; readonly stage: number }
  | { readonly status: 'solved'; readonly next: number[] }
  | { readonly status: 'reset'; readonly next: number[] }
  | { readonly status: 'invalid' };

const INVALID: PuzzleOutcome = { status: 'invalid' };

/**
 * Ceiling on any progress or input array, and on a lights-out grid.
 *
 * Bounded so a hostile peer cannot make the host allocate or iterate an
 * arbitrarily large array. No real puzzle comes close.
 */
const MAX_LEN = 4096;

/** Nesting limit for `all`, so a cyclic or absurdly deep definition terminates. */
const MAX_DEPTH = 6;

/** GF(2) elimination is O(n^2) in bigint ops; 20x20 is far beyond any puzzle. */
const SOLVABLE_MAX_CELLS = 400;

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/**
 * Bound on any single value, so an absurd magnitude from a peer is rejected
 * rather than propagated into an index or a length calculation.
 */
const MAX_VALUE = 1_000_000;

/** Integers only — this also rejects NaN, ±Infinity and fractional values. */
function isCell(v: number | undefined): v is number {
  return v !== undefined && Number.isInteger(v) && Math.abs(v) <= MAX_VALUE;
}

function validArray(a: readonly number[]): boolean {
  if (a.length > MAX_LEN) return false;
  for (const v of a) {
    if (!isCell(v)) return false;
  }
  return true;
}

function validIndexArray(a: readonly number[]): boolean {
  if (!validArray(a)) return false;
  for (const v of a) {
    if (v < 0) return false;
  }
  return true;
}

function validDims(w: number, h: number): boolean {
  return Number.isInteger(w) && Number.isInteger(h) && w > 0 && h > 0 && w * h <= MAX_LEN;
}

// ---------------------------------------------------------------------------
// Set helpers for `pattern`
// ---------------------------------------------------------------------------

/** Canonical form of a toggle set: ascending, deduplicated. */
function canonSet(values: readonly number[]): number[] {
  return [...new Set(values)].sort((a, b) => a - b);
}

function sameSet(a: readonly number[], b: readonly number[]): boolean {
  const sa = canonSet(a);
  const sb = canonSet(b);
  if (sa.length !== sb.length) return false;
  for (let i = 0; i < sa.length; i++) {
    if (sa[i] !== sb[i]) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// lightsOut geometry
// ---------------------------------------------------------------------------

/**
 * Cells toggled by pressing `i`: itself plus its four orthogonal neighbours,
 * CLAMPED at the edges — no wrapping.
 *
 * Clamping rather than wrapping is a design choice, not an oversight: it makes
 * corner and edge presses affect fewer cells, which is what gives a small board
 * enough structure to feel like a puzzle instead of a uniform torus. It also
 * changes solvability, which is precisely why `isSolvable` below models this
 * exact adjacency and not a textbook wrapped one.
 */
function pressAffects(i: number, w: number, h: number): number[] {
  const r = Math.floor(i / w);
  const c = i % w;
  const out = [i];
  if (r > 0) out.push(i - w);
  if (r < h - 1) out.push(i + w);
  if (c > 0) out.push(i - 1);
  if (c < w - 1) out.push(i + 1);
  return out;
}

// ---------------------------------------------------------------------------
// `all` progress partitioning
// ---------------------------------------------------------------------------

/**
 * Progress for `all` is a length-prefixed segment per child, in declaration
 * order: `[len0, ...seg0, len1, ...seg1, ...]`.
 *
 * Length prefixes rather than fixed offsets because a child's progress length is
 * not constant (a `sequence` grows as it is entered), and rather than a nested
 * encoding because the wire format is a flat `number[]`. The prefixes make the
 * array self-describing, so a truncated, padded or reordered array from a peer
 * fails to parse instead of being silently reinterpreted as a different
 * puzzle's state.
 *
 * Input for `all` is `[childIndex, ...childInput]`: explicit routing, so the
 * outcome does not depend on which child the host happens to try first.
 */
function splitSegments(progress: readonly number[], count: number): number[][] | null {
  const out: number[][] = [];
  let i = 0;
  for (let c = 0; c < count; c++) {
    const len = progress[i];
    if (len === undefined || !Number.isInteger(len) || len < 0 || len > MAX_LEN) return null;
    const start = i + 1;
    const end = start + len;
    if (end > progress.length) return null;
    out.push(progress.slice(start, end));
    i = end;
  }
  // Trailing junk means the array was not produced by this scheme.
  return i === progress.length ? out : null;
}

function joinSegments(segments: readonly (readonly number[])[]): number[] {
  const out: number[] = [];
  for (const s of segments) {
    out.push(s.length);
    for (const v of s) out.push(v);
  }
  return out;
}

// ---------------------------------------------------------------------------
// initialProgress
// ---------------------------------------------------------------------------

export function initialProgress(v: Verifier): number[] {
  switch (v.v) {
    case 'sequence':
    case 'pattern':
    case 'state':
      return [];
    case 'lightsOut':
      return [...v.start];
    case 'offering':
      // -1 = empty pedestal. A sentinel rather than a shorter array so the
      // length always equals the slot count and a partial board is unambiguous.
      return v.slots.map(() => -1);
    case 'all':
      return joinSegments(v.of.map(initialProgress));
    default:
      return assertNever(v, 'Verifier');
  }
}

// ---------------------------------------------------------------------------
// isSatisfied
// ---------------------------------------------------------------------------

export function isSatisfied(v: Verifier, progress: readonly number[], evalCond: (c: Condition) => boolean): boolean {
  return satisfied(v, progress, evalCond, 0);
}

function satisfied(
  v: Verifier,
  progress: readonly number[],
  evalCond: (c: Condition) => boolean,
  depth: number,
): boolean {
  if (depth > MAX_DEPTH || !validArray(progress)) return false;
  switch (v.v) {
    case 'sequence':
      return progress.length === v.order.length && isPrefixOfOrder(v.order, progress);
    case 'pattern':
      return validIndexArray(progress) && sameSet(progress, v.target);
    case 'lightsOut': {
      if (!validDims(v.width, v.height) || progress.length !== v.width * v.height) return false;
      for (const cell of progress) {
        if (cell !== 0) return false;
      }
      return true;
    }
    case 'offering':
      return offeringCorrect(v.slots, progress) === v.slots.length;
    case 'state': {
      for (const c of v.all) {
        if (!evalCond(c)) return false;
      }
      return true;
    }
    case 'all': {
      const segments = splitSegments(progress, v.of.length);
      if (segments === null) return false;
      for (let i = 0; i < v.of.length; i++) {
        const child = v.of[i];
        const seg = segments[i];
        if (child === undefined || seg === undefined) return false;
        if (!satisfied(child, seg, evalCond, depth + 1)) return false;
      }
      return true;
    }
    default:
      return assertNever(v, 'Verifier');
  }
}

function isPrefixOfOrder(order: readonly number[], progress: readonly number[]): boolean {
  if (progress.length > order.length) return false;
  for (let i = 0; i < progress.length; i++) {
    if (progress[i] !== order[i]) return false;
  }
  return true;
}

/**
 * How many pedestals hold the right item.
 *
 * `progress[k]` is an index into the verifier's own `slots` array, so the item
 * vocabulary is the offering's declaration order — no separate item table to
 * keep in step. Comparing by declared item rather than by index makes two slots
 * wanting the same item interchangeable, which is what a player would expect.
 */
function offeringCorrect(
  slots: readonly { readonly at: number; readonly item: string }[],
  progress: readonly number[],
): number {
  if (progress.length !== slots.length) return -1;
  let correct = 0;
  for (let k = 0; k < slots.length; k++) {
    const placed = progress[k];
    const want = slots[k];
    if (placed === undefined || want === undefined) return -1;
    if (placed === -1) continue;
    if (placed < 0 || placed >= slots.length) return -1;
    if (slots[placed]?.item === want.item) correct += 1;
  }
  return correct;
}

// ---------------------------------------------------------------------------
// applyInput
// ---------------------------------------------------------------------------

export function applyInput(
  v: Verifier,
  progress: readonly number[],
  input: readonly number[],
  evalCond: (c: Condition) => boolean,
): PuzzleOutcome {
  return apply(v, progress, input, evalCond, 0);
}

function apply(
  v: Verifier,
  progress: readonly number[],
  input: readonly number[],
  evalCond: (c: Condition) => boolean,
  depth: number,
): PuzzleOutcome {
  if (depth > MAX_DEPTH) return INVALID;
  if (!validArray(progress) || !validArray(input)) return INVALID;

  switch (v.v) {
    case 'sequence': {
      if (input.length !== 1) return INVALID;
      const value = input[0];
      if (value === undefined || !isPrefixOfOrder(v.order, progress)) return INVALID;
      if (v.order[progress.length] === value) {
        const next = [...progress, value];
        return next.length === v.order.length ? { status: 'solved', next } : { status: 'progress', next, stage: next.length };
      }
      return v.resetOnWrong
        ? { status: 'reset', next: [] }
        : { status: 'progress', next: [...progress], stage: progress.length };
    }

    case 'pattern': {
      if (input.length !== 1) return INVALID;
      const value = input[0];
      if (value === undefined || value < 0 || !validIndexArray(progress)) return INVALID;
      const set = new Set(progress);
      if (set.has(value)) set.delete(value);
      else set.add(value);
      const next = canonSet([...set]);
      return sameSet(next, v.target) ? { status: 'solved', next } : { status: 'progress', next, stage: next.length };
    }

    case 'lightsOut': {
      if (!validDims(v.width, v.height)) return INVALID;
      const n = v.width * v.height;
      if (progress.length !== n || input.length !== 1) return INVALID;
      const at = input[0];
      if (at === undefined || at < 0 || at >= n) return INVALID;
      const next: number[] = [];
      for (const cell of progress) {
        if (cell !== 0 && cell !== 1) return INVALID;
        next.push(cell);
      }
      for (const j of pressAffects(at, v.width, v.height)) {
        next[j] = (next[j] ?? 0) === 0 ? 1 : 0;
      }
      const cleared = next.every((c) => c === 0);
      return cleared
        ? { status: 'solved', next }
        : { status: 'progress', next, stage: next.reduce((acc, c) => acc + (c === 0 ? 1 : 0), 0) };
    }

    case 'offering': {
      if (input.length !== 2) return INVALID;
      const at = input[0];
      const itemIndex = input[1];
      if (at === undefined || itemIndex === undefined) return INVALID;
      if (itemIndex < 0 || itemIndex >= v.slots.length) return INVALID;
      if (progress.length !== v.slots.length) return INVALID;
      const k = v.slots.findIndex((s) => s.at === at);
      if (k < 0) return INVALID;
      const next = [...progress];
      next[k] = itemIndex;
      const correct = offeringCorrect(v.slots, next);
      if (correct < 0) return INVALID;
      // A wrong item stays on the pedestal: the player can see their mistake and
      // swap it, which is kinder than silently rejecting the placement.
      return correct === v.slots.length
        ? { status: 'solved', next }
        : { status: 'progress', next, stage: correct };
    }

    case 'state': {
      // The input carries no information for a `state` puzzle — only the world
      // does — but it is still validated as a single non-negative element index.
      // A `state` puzzle is triggered by interacting with something, so an
      // input that could not have come from an interaction is not a trigger,
      // and accepting one would let a peer solve the puzzle with an empty
      // packet.
      const at = input[0];
      if (input.length !== 1 || at === undefined || at < 0) return INVALID;
      for (const c of v.all) {
        if (!evalCond(c)) {
          // `reset` rather than `progress`: there is no accumulated progress to
          // lose, and `reset` is the signal the UI uses to play the "nothing
          // happens" feedback and to increment the failed-attempt counter that
          // drives the hint system.
          return { status: 'reset', next: [] };
        }
      }
      return { status: 'solved', next: [1] };
    }

    case 'all': {
      const segments = splitSegments(progress, v.of.length);
      if (segments === null || input.length < 1) return INVALID;
      const childIndex = input[0];
      if (childIndex === undefined || childIndex < 0 || childIndex >= v.of.length) return INVALID;
      const child = v.of[childIndex];
      const seg = segments[childIndex];
      if (child === undefined || seg === undefined) return INVALID;

      const res = apply(child, seg, input.slice(1), evalCond, depth + 1);
      if (res.status === 'invalid') return INVALID;
      segments[childIndex] = res.next;
      const next = joinSegments(segments);

      let done = 0;
      for (let i = 0; i < v.of.length; i++) {
        const c = v.of[i];
        const s = segments[i];
        if (c !== undefined && s !== undefined && satisfied(c, s, evalCond, depth + 1)) done += 1;
      }
      if (done === v.of.length) return { status: 'solved', next };
      if (res.status === 'reset') return { status: 'reset', next };
      return { status: 'progress', next, stage: done };
    }

    default:
      return assertNever(v, 'Verifier');
  }
}

// ---------------------------------------------------------------------------
// progressFraction — for the UI's progress readout. Never throws, never NaN.
// ---------------------------------------------------------------------------

export function progressFraction(v: Verifier, progress: readonly number[]): number {
  if (!validArray(progress)) return 0;
  switch (v.v) {
    case 'sequence': {
      if (v.order.length === 0) return 1;
      if (!isPrefixOfOrder(v.order, progress)) return 0;
      return clamp01(progress.length / v.order.length);
    }
    case 'pattern': {
      if (v.target.length === 0) return progress.length === 0 ? 1 : 0;
      const target = new Set(v.target);
      const set = new Set(progress);
      let inter = 0;
      for (const value of set) {
        if (target.has(value)) inter += 1;
      }
      // Extra toggles count against the player, so the readout cannot sit at 1
      // while the set is still wrong.
      const extra = set.size - inter;
      return clamp01((inter - extra) / v.target.length);
    }
    case 'lightsOut': {
      if (!validDims(v.width, v.height)) return 0;
      const n = v.width * v.height;
      if (progress.length !== n) return 0;
      let zeros = 0;
      for (const c of progress) {
        if (c === 0) zeros += 1;
      }
      return clamp01(zeros / n);
    }
    case 'offering': {
      if (v.slots.length === 0) return 1;
      const correct = offeringCorrect(v.slots, progress);
      return correct < 0 ? 0 : clamp01(correct / v.slots.length);
    }
    case 'state':
      // No accumulated state to report; the solve marker is all there is.
      return progress[0] === 1 ? 1 : 0;
    case 'all': {
      if (v.of.length === 0) return 1;
      const segments = splitSegments(progress, v.of.length);
      if (segments === null) return 0;
      let total = 0;
      for (let i = 0; i < v.of.length; i++) {
        const c = v.of[i];
        const s = segments[i];
        if (c !== undefined && s !== undefined) total += progressFraction(c, s);
      }
      return clamp01(total / v.of.length);
    }
    default:
      return assertNever(v, 'Verifier');
  }
}

function clamp01(x: number): number {
  if (!Number.isFinite(x)) return 0;
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

// ---------------------------------------------------------------------------
// Solvability
// ---------------------------------------------------------------------------

/**
 * Is this verifier's declared starting state reachable to a solution?
 *
 * Only `lightsOut` can be declared unsolvable by accident, and an unsolvable
 * lights-out board is indistinguishable from a bug to the player: they will
 * press every cell, conclude the game is broken, and be right. A data-integrity
 * test runs this over every puzzle definition, so an unsolvable board is caught
 * at test time rather than by a stuck player.
 *
 * Pressing a cell twice is the identity and presses commute, so a solution is a
 * subset of cells — i.e. a vector `x` over GF(2) with `A x = start`, where
 * column `j` of `A` is the set of cells that pressing `j` toggles (see
 * `pressAffects`; clamped, not wrapped). Solvability is therefore ordinary
 * Gaussian elimination over GF(2), done here on bigint bitmask rows with the
 * target vector carried as bit `n`.
 */
export function isSolvable(v: Verifier): boolean {
  switch (v.v) {
    case 'lightsOut':
      return lightsOutSolvable(v.width, v.height, v.start);
    case 'all': {
      for (const child of v.of) {
        if (!isSolvable(child)) return false;
      }
      return true;
    }
    case 'sequence':
    case 'pattern':
    case 'offering':
    case 'state':
      // These are solvable by construction: the solution is the declared data.
      return true;
    default:
      return assertNever(v, 'Verifier');
  }
}

function lightsOutSolvable(w: number, h: number, start: readonly number[]): boolean {
  if (!validDims(w, h)) return false;
  const n = w * h;
  if (n > SOLVABLE_MAX_CELLS || start.length !== n) return false;
  for (const c of start) {
    if (c !== 0 && c !== 1) return false;
  }

  const augBit = 1n << BigInt(n);
  const rows: bigint[] = [];
  for (let i = 0; i < n; i++) {
    let row = 0n;
    // The matrix is symmetric, so row i may be built from what pressing i
    // affects rather than from what affects i.
    for (const j of pressAffects(i, w, h)) row |= 1n << BigInt(j);
    if (start[i] === 1) row |= augBit;
    rows.push(row);
  }
  const at = (i: number): bigint => rows[i] ?? 0n;

  let rank = 0;
  for (let col = 0; col < n && rank < n; col++) {
    const bit = 1n << BigInt(col);
    let pivot = -1;
    for (let r = rank; r < n; r++) {
      if ((at(r) & bit) !== 0n) {
        pivot = r;
        break;
      }
    }
    if (pivot < 0) continue;
    const swap = at(rank);
    rows[rank] = at(pivot);
    rows[pivot] = swap;
    for (let r = 0; r < n; r++) {
      if (r !== rank && (at(r) & bit) !== 0n) rows[r] = at(r) ^ at(rank);
    }
    rank += 1;
  }

  // Inconsistent iff some row reduced to `0 = 1`.
  for (let r = 0; r < n; r++) {
    const row = at(r);
    if ((row & (augBit - 1n)) === 0n && (row & augBit) !== 0n) return false;
  }
  return true;
}
