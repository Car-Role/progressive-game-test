/**
 * The one drop roll.
 *
 * Pure: a node definition, a resolved stat block, an RNG and a condition
 * evaluator go in; a list of item stacks comes out. Nothing here reads state,
 * so the interesting guarantees are testable as arithmetic rather than by
 * running a simulation:
 *
 *  - **`oneOf` is one weighted pick.** Entries sharing a group are mutually
 *    exclusive, resolved with exactly ONE float draw, so a rock can never yield
 *    two gems. Expressing this in the roll rather than in the node table is what
 *    lets the gem economy be retuned by editing numbers.
 *  - **`when` gates a drop entirely.** Coal from ore rock needs Geology; the
 *    same evaluator that gates modifiers and quests gates this, injected so the
 *    function stays pure.
 *  - **Archaeology finds are NOT rolled here.** `dig_spot` and `fishing_spot`
 *    list them in their tables, but the pity model in `HarvestSystem` is their
 *    only source. Two independent sources for one item would make the pity
 *    guarantee — the headline fix of this build — unverifiable, because a player
 *    could acquire an item without the counter that guarantees it ever moving.
 *
 * The draw discipline is deliberate: draws happen in `def.drops` array order,
 * and a `oneOf` group is resolved at the position of its FIRST member. Array
 * order is identical on every peer, so the number and order of draws is a pure
 * function of the data — which is what keeps the shared RNG stream convergent.
 */

import { ARCHAEOLOGY } from '../../data/museum';
import type { Condition } from '../../data/schema/effects';
import type { DropEntry, ResourceNodeDef } from '../../data/schema/items';
import type { ItemId } from '../../data/ids';
import type { Rng } from '../../core/Rng';
import type { ItemStack } from '../inventory/ops';

/**
 * The slice of a `StatBlock` a drop roll depends on.
 *
 * Declared structurally rather than as `StatBlock` so a test — or a future
 * automation structure that has no player behind it — can supply nine numbers
 * instead of fifty-three. A real `StatBlock` satisfies it.
 */
export interface DropYieldStats {
  readonly gatherYield: number;
  readonly woodYield: number;
  readonly stoneYield: number;
  readonly oreYield: number;
  readonly cropYield: number;
  readonly fishYield: number;
  readonly digYield: number;
  readonly gemChance: number;
  readonly coalChance: number;
}

/** Neutral stats: every multiplier 1, every additive chance 0. */
export const NEUTRAL_YIELD: DropYieldStats = {
  gatherYield: 1,
  woodYield: 1,
  stoneYield: 1,
  oreYield: 1,
  cropYield: 1,
  fishYield: 1,
  digYield: 1,
  gemChance: 0,
  coalChance: 0,
};

const GEMS: ReadonlySet<string> = new Set(['ruby', 'emerald', 'topaz', 'amethyst']);
const ORES: ReadonlySet<string> = new Set([
  'coal', 'copper_ore', 'iron_ore', 'silver_ore', 'gold_ore', 'mithril_ore', 'uranium',
]);
const CROPS: ReadonlySet<string> = new Set(['beet', 'wheat', 'cotton', 'pumpkin', 'nightshade']);
const ARCHAEOLOGY_ITEMS: ReadonlySet<string> = new Set(Object.keys(ARCHAEOLOGY));

/** True for an item whose only legitimate source is the pity model. */
export function isArchaeologyItem(item: ItemId): boolean {
  return ARCHAEOLOGY_ITEMS.has(item);
}

const clamp01 = (n: number): number => (n < 0 ? 0 : n > 1 ? 1 : n);

function eligible(entry: DropEntry, evalCond: (c: Condition) => boolean): boolean {
  if (isArchaeologyItem(entry.item)) return false;
  if (entry.when === undefined) return true;
  for (const c of entry.when) if (!evalCond(c)) return false;
  return true;
}

/** Per-entry chance for an independent (ungrouped) entry. */
function independentChance(entry: DropEntry, s: DropYieldStats): number {
  const bonus = entry.item === 'coal' ? Math.max(0, s.coalChance) : GEMS.has(entry.item) ? Math.max(0, s.gemChance) : 0;
  return clamp01(entry.chance + bonus);
}

/**
 * How much a rolled quantity is scaled.
 *
 * Node-level and item-level multipliers are kept apart so nothing double-counts:
 * `fishYield` scales a fishing spot's whole haul, and is therefore NOT applied
 * again to the fish item itself.
 */
function quantityMul(entry: DropEntry, def: ResourceNodeDef, s: DropYieldStats): number {
  let m = Math.max(0, s.gatherYield);
  if (def.id === 'dig_spot') m *= Math.max(0, s.digYield);
  else if (def.id === 'fishing_spot') m *= Math.max(0, s.fishYield);

  const item: string = entry.item;
  if (item === 'wood') m *= Math.max(0, s.woodYield);
  else if (item === 'stone') m *= Math.max(0, s.stoneYield);
  else if (ORES.has(item)) m *= Math.max(0, s.oreYield);
  else if (CROPS.has(item)) m *= Math.max(0, s.cropYield);
  return m;
}

/**
 * Quantity for a successful entry.
 *
 * Gems are exempt from yield scaling: their rarity is expressed entirely as a
 * chance, and multiplying a 1..1 gem drop would turn a yield bonus into a gem
 * printer.
 */
function quantityOf(entry: DropEntry, def: ResourceNodeDef, s: DropYieldStats, rng: Rng): number {
  const lo = Math.max(0, Math.floor(entry.min));
  const hi = Math.max(lo, Math.floor(entry.max));
  const base = hi > lo ? rng.int(lo, hi + 1) : lo;
  if (base <= 0) return 0;
  if (GEMS.has(entry.item)) return base;
  return Math.max(1, Math.floor(base * quantityMul(entry, def, s)));
}

/**
 * Resolve one mutually-exclusive group with a single draw.
 *
 * `gemChance` is applied to the group TOTAL rather than to each member, then the
 * members are rescaled proportionally. Adding the bonus per member would both
 * distort the gem mix and let four 0.006 entries plus a +0.15 bonus add up past
 * certainty — at which point "at most one gem" would still hold but "gems are
 * rare" would not.
 */
function pickFromGroup(
  members: readonly DropEntry[],
  s: DropYieldStats,
  rng: Rng,
): DropEntry | null {
  let total = 0;
  for (const m of members) total += Math.max(0, m.chance);

  const allGems = members.every((m) => GEMS.has(m.item));
  const target = clamp01(total + (allGems ? Math.max(0, s.gemChance) : 0));
  const scale = total > 0 ? target / total : 0;

  // Exactly one draw, always — including when the group cannot succeed, so the
  // stream advances identically regardless of the data's chance values.
  const r = rng.float();
  let acc = 0;
  for (const m of members) {
    acc += Math.max(0, m.chance) * scale;
    if (r < acc) return m;
  }
  return null;
}

function merge(into: ItemStack[], item: ItemId, n: number): void {
  if (n <= 0) return;
  for (let i = 0; i < into.length; i++) {
    const cur = into[i];
    if (cur !== undefined && cur.item === item) {
      into[i] = { item, n: cur.n + n };
      return;
    }
  }
  into.push({ item, n });
}

/**
 * Roll a node's drop table once.
 *
 * Results are merged per item so a caller emits one `ItemGained` per item
 * rather than one per table entry.
 */
export function rollDrops(
  def: ResourceNodeDef,
  stats: DropYieldStats,
  rng: Rng,
  evalCond: (c: Condition) => boolean,
): ItemStack[] {
  const out: ItemStack[] = [];
  const resolved = new Set<string>();

  for (const entry of def.drops) {
    if (entry.oneOf === undefined) {
      if (!eligible(entry, evalCond)) continue;
      if (!rng.bool(independentChance(entry, stats))) continue;
      merge(out, entry.item, quantityOf(entry, def, stats, rng));
      continue;
    }

    const group = entry.oneOf;
    if (resolved.has(group)) continue;
    resolved.add(group);
    const members = def.drops.filter((e) => e.oneOf === group && eligible(e, evalCond));
    if (members.length === 0) continue;
    const picked = pickFromGroup(members, stats, rng);
    if (picked !== null) merge(out, picked.item, quantityOf(picked, def, stats, rng));
  }

  return out;
}
