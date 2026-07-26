/**
 * The complete id vocabulary. FROZEN after Wave 0 — integrator-owned barrel.
 *
 * Naming every id before any definition exists is the single highest-leverage
 * decision in the build: it is what lets a dozen agents author disjoint data
 * tables concurrently with zero cross-dependencies, and it turns "does this
 * reference exist?" from a runtime question into a compile-time one.
 */

export * from './resources';
export * from './equipment';
export * from './skills';
export * from './world';
export * from './content';

import type { ResourceId, ConsumableId, KeyItemId, ArchaeologyItemId, SigilId } from './resources';
import type { ToolId, WeaponId, AccessoryId } from './equipment';
import { RESOURCE_IDS, CONSUMABLE_IDS, ARCHAEOLOGY_ITEM_IDS } from './resources';
import { TOOL_IDS, WEAPON_IDS, ACCESSORY_IDS } from './equipment';

/**
 * Anything that can occupy an inventory slot, a recipe input, a shop listing,
 * a drop table entry, or a museum donation.
 *
 * One union rather than per-category unions, because every one of those five
 * subsystems needs to accept all of them. Splitting it would force each to
 * either duplicate the union or accept a widened `string`.
 */
export type ItemId =
  | ResourceId
  | ToolId
  | WeaponId
  | AccessoryId
  | ConsumableId
  | KeyItemId
  | ArchaeologyItemId
  | SigilId;

export const KEY_ITEM_IDS = [
  'gold_key', 'silver_key', 'ancient_seal', 'frozen_seal', 'fire_seal', 'skull_seal',
  'galaxy_seal', 'museum_seal', 'heart_container', 'legendary_gem', 'golden_egg', 'holy_relic',
] as const satisfies readonly KeyItemId[];

export const SIGIL_IDS = ['slime_sigil', 'skull_sigil'] as const satisfies readonly SigilId[];

/** Every item id in the game. Used by data-integrity tests to iterate. */
export const ITEM_IDS: readonly ItemId[] = [
  ...RESOURCE_IDS,
  ...TOOL_IDS,
  ...WEAPON_IDS,
  ...ACCESSORY_IDS,
  ...CONSUMABLE_IDS,
  ...KEY_ITEM_IDS,
  ...ARCHAEOLOGY_ITEM_IDS,
  ...SIGIL_IDS,
];

/**
 * Guards against a duplicate id sneaking in across two domain files — which
 * `satisfies` cannot catch, since a union silently absorbs duplicates. Called
 * by a data-integrity test rather than at module load, so a violation is a
 * clear test failure rather than a mystery crash during boot.
 */
export function findDuplicateItemIds(): ItemId[] {
  const seen = new Set<string>();
  const dupes: ItemId[] = [];
  for (const id of ITEM_IDS) {
    if (seen.has(id)) dupes.push(id);
    seen.add(id);
  }
  return dupes;
}
