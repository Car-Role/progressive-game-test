/**
 * Pure inventory algebra.
 *
 * Every one of these functions takes an inventory and returns a NEW one; none
 * of them touches `GameState`. That is deliberate on three counts:
 *
 *  1. Stack maths, merge/split and sorting are where inventory bugs live, and a
 *     pure function is testable exhaustively without booting a simulation.
 *  2. Crafting, harvesting and trading all need "put these items in a bag" with
 *     identical semantics. One implementation means one answer, and one answer
 *     is what keeps two peers convergent.
 *  3. A caller can validate a whole multi-step change against a copy and commit
 *     only if every step succeeded — which is how bulk crafting becomes atomic
 *     rather than "consumed the inputs, produced nothing".
 */

import { CONSUMABLES } from '../../data/consumables';
import { RESOURCES } from '../../data/resources';
import { ITEM_IDS, type ItemId } from '../../data/ids';
import type { ConsumableDef, ResourceDef } from '../../data/schema/items';
import type { InventorySlot } from '../../state/PlayerState';

export type Inventory = readonly (InventorySlot | null)[];
export type MutableInventory = (InventorySlot | null)[];

/** One item id and a quantity. The shape recipes, drops and refunds all speak. */
export interface ItemStack {
  readonly item: ItemId;
  readonly n: number;
}

// ---------------------------------------------------------------------------
// Stack sizes
// ---------------------------------------------------------------------------

const RESOURCE_TABLE = RESOURCES as Record<string, ResourceDef | undefined>;
const CONSUMABLE_TABLE = CONSUMABLES as Record<string, ConsumableDef | undefined>;

/**
 * Max units of `item` in one slot.
 *
 * Resources and consumables declare their own `stack`. Everything else — tools,
 * weapons, accessories, key items, archaeology finds — stacks to 1. That is not
 * a fallback for missing data: a tool carries per-instance identity in the
 * player's head ("my spare pickaxe"), and merging two of them into a slot is
 * exactly the kind of silent loss this module exists to prevent.
 */
export function stackSizeOf(item: ItemId): number {
  const res = RESOURCE_TABLE[item];
  if (res !== undefined) return res.stack;
  const con = CONSUMABLE_TABLE[item];
  if (con !== undefined) return con.stack;
  return 1;
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

export function countItem(inv: Inventory, item: ItemId): number {
  let total = 0;
  for (const slot of inv) {
    if (slot !== null && slot.item === item) total += slot.n;
  }
  return total;
}

/** Index of the first slot holding `item`, or -1. */
export function findSlot(inv: Inventory, item: ItemId): number {
  for (let i = 0; i < inv.length; i++) {
    const slot = inv[i];
    if (slot !== null && slot !== undefined && slot.item === item) return i;
  }
  return -1;
}

export function freeSlotCount(inv: Inventory): number {
  let free = 0;
  for (const slot of inv) if (slot === null) free++;
  return free;
}

/** Deep-enough copy: slot objects are replaced so a caller can discard a
 *  candidate inventory without having mutated the live one. */
export function cloneInventory(inv: Inventory): MutableInventory {
  return inv.map((s) => (s === null || s === undefined ? null : { item: s.item, n: s.n }));
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

export interface AddResult {
  readonly inv: MutableInventory;
  /** Units that did not fit. Callers must place these somewhere, never drop them. */
  readonly overflow: number;
}

/**
 * Top up existing partial stacks first, then open new slots.
 *
 * Filling partial stacks before empty ones is what stops an inventory
 * fragmenting into a dozen stacks of three, which is the state in which a
 * player believes they are out of space while holding almost nothing.
 */
export function addItem(inv: Inventory, item: ItemId, n: number, stackSize = stackSizeOf(item)): AddResult {
  const out = cloneInventory(inv);
  if (n <= 0) return { inv: out, overflow: 0 };
  const cap = Math.max(1, Math.floor(stackSize));
  let left = Math.floor(n);

  for (let i = 0; i < out.length && left > 0; i++) {
    const slot = out[i];
    if (slot === null || slot === undefined || slot.item !== item) continue;
    const room = cap - slot.n;
    if (room <= 0) continue;
    const take = Math.min(room, left);
    out[i] = { item, n: slot.n + take };
    left -= take;
  }
  for (let i = 0; i < out.length && left > 0; i++) {
    if (out[i] !== null) continue;
    const take = Math.min(cap, left);
    out[i] = { item, n: take };
    left -= take;
  }
  return { inv: out, overflow: left };
}

export interface AddManyResult {
  readonly inv: MutableInventory;
  readonly overflow: ItemStack[];
}

/** `addItem` over a list, accumulating what did not fit. Order is preserved so
 *  the result is a pure function of the input list. */
export function addManyItems(inv: Inventory, stacks: readonly ItemStack[]): AddManyResult {
  let cur: MutableInventory = cloneInventory(inv);
  const overflow: ItemStack[] = [];
  for (const st of stacks) {
    const r = addItem(cur, st.item, st.n);
    cur = r.inv;
    if (r.overflow > 0) overflow.push({ item: st.item, n: r.overflow });
  }
  return { inv: cur, overflow };
}

export interface RemoveResult {
  readonly inv: MutableInventory;
  /** Units actually taken. Less than `n` means the inventory did not hold enough. */
  readonly removed: number;
}

/** Drains from the lowest slot index upward, so the result is order-stable. */
export function removeItem(inv: Inventory, item: ItemId, n: number): RemoveResult {
  const out = cloneInventory(inv);
  if (n <= 0) return { inv: out, removed: 0 };
  let left = Math.floor(n);
  for (let i = 0; i < out.length && left > 0; i++) {
    const slot = out[i];
    if (slot === null || slot === undefined || slot.item !== item) continue;
    const take = Math.min(slot.n, left);
    left -= take;
    out[i] = slot.n === take ? null : { item, n: slot.n - take };
  }
  return { inv: out, removed: Math.floor(n) - left };
}

// ---------------------------------------------------------------------------
// Moving
// ---------------------------------------------------------------------------

export type MoveKind = 'none' | 'move' | 'swap' | 'merge' | 'split';

export interface MoveResult {
  readonly inv: MutableInventory;
  readonly kind: MoveKind;
  readonly moved: number;
}

/**
 * Move up to `n` units from one slot to another.
 *
 * Four outcomes, distinguished because the caller has to keep hotbar indices
 * coherent and each one implies a different remap:
 *   - `move`  whole stack into an empty slot
 *   - `split` part of a stack into an empty slot, or a partial merge
 *   - `merge` whole stack folded into a matching stack
 *   - `swap`  two different items exchange places (whole stacks only)
 *
 * A partial move of a stack onto a *different* item is refused rather than
 * silently promoted to a swap: the player asked for something the slot cannot
 * express, and guessing produces a layout they did not intend.
 */
export function moveSlot(inv: Inventory, from: number, to: number, n?: number): MoveResult {
  const out = cloneInventory(inv);
  const src = out[from];
  const dst = out[to];
  if (from === to || src === null || src === undefined || dst === undefined) {
    return { inv: out, kind: 'none', moved: 0 };
  }
  const want = n === undefined ? src.n : Math.min(Math.floor(n), src.n);
  if (want <= 0) return { inv: out, kind: 'none', moved: 0 };
  const cap = stackSizeOf(src.item);

  if (dst === null) {
    if (want >= src.n) {
      out[to] = { item: src.item, n: src.n };
      out[from] = null;
      return { inv: out, kind: 'move', moved: src.n };
    }
    out[to] = { item: src.item, n: want };
    out[from] = { item: src.item, n: src.n - want };
    return { inv: out, kind: 'split', moved: want };
  }

  if (dst.item === src.item) {
    const room = cap - dst.n;
    if (room <= 0) return { inv: out, kind: 'none', moved: 0 };
    const moved = Math.min(room, want);
    out[to] = { item: dst.item, n: dst.n + moved };
    const whole = moved >= src.n;
    out[from] = whole ? null : { item: src.item, n: src.n - moved };
    return { inv: out, kind: whole ? 'merge' : 'split', moved };
  }

  if (want < src.n) return { inv: out, kind: 'none', moved: 0 };
  out[to] = { item: src.item, n: src.n };
  out[from] = { item: dst.item, n: dst.n };
  return { inv: out, kind: 'swap', moved: src.n };
}

/** Split `n` units into an empty destination slot. A thin, intention-revealing
 *  wrapper over `moveSlot`; it refuses anything that is not a true split. */
export function splitStack(inv: Inventory, from: number, to: number, n: number): MoveResult {
  const src = inv[from];
  const dst = inv[to];
  if (src === null || src === undefined || dst !== null || n <= 0 || n >= src.n) {
    return { inv: cloneInventory(inv), kind: 'none', moved: 0 };
  }
  return moveSlot(inv, from, to, n);
}

// ---------------------------------------------------------------------------
// Sorting
// ---------------------------------------------------------------------------

/** Canonical item order. Using the frozen id vocabulary rather than the display
 *  name keeps the sort identical on every peer and in every locale. */
const ITEM_ORDER = new Map<string, number>(ITEM_IDS.map((id, i) => [id, i]));

/**
 * Merge every stack of the same item, then lay them out in canonical id order
 * with empty slots trailing.
 *
 * Idempotent by construction: the output is a pure function of the multiset of
 * items held, so sorting a sorted inventory is a no-op. Stable in the only
 * sense that matters here — two inventories holding the same items always sort
 * to the same arrangement, regardless of how they got there.
 */
export function sortInventory(inv: Inventory): MutableInventory {
  const totals = new Map<string, number>();
  for (const slot of inv) {
    if (slot === null || slot === undefined) continue;
    totals.set(slot.item, (totals.get(slot.item) ?? 0) + slot.n);
  }
  const items = [...totals.keys()].sort((a, b) => {
    const ai = ITEM_ORDER.get(a) ?? Number.MAX_SAFE_INTEGER;
    const bi = ITEM_ORDER.get(b) ?? Number.MAX_SAFE_INTEGER;
    return ai === bi ? (a < b ? -1 : a > b ? 1 : 0) : ai - bi;
  });

  const out: MutableInventory = new Array<InventorySlot | null>(inv.length).fill(null);
  let at = 0;
  for (const item of items) {
    const id = item as ItemId;
    const cap = stackSizeOf(id);
    let left = totals.get(item) ?? 0;
    while (left > 0 && at < out.length) {
      const take = Math.min(cap, left);
      out[at] = { item: id, n: take };
      left -= take;
      at++;
    }
    // An inventory that cannot hold its own contents is unreachable through the
    // commands here, but silently discarding the tail would be unforgivable, so
    // the remainder is folded back into the last written slot instead.
    if (left > 0 && at > 0) {
      const last = out[at - 1];
      if (last !== null && last !== undefined) out[at - 1] = { item: last.item, n: last.n + left };
    }
  }
  return out;
}
