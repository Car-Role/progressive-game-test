/**
 * The resource table — every `ResourceId` with its tier, market value, stack
 * size and art.
 *
 * Typed `Record<ResourceId, ResourceDef>` rather than `Partial<...>`: the
 * compiler then refuses the file until every id in the frozen vocabulary has an
 * entry, which is what makes "no dangling reference, no unread data" a
 * build-time property instead of a QA task.
 *
 * Two balance invariants are asserted by `resources.test.ts` rather than
 * enforced here, because they are curves and not constants:
 *
 *   1. Value is roughly monotonic in tier (per-tier bands, not exact numbers),
 *      so the market cannot be farmed by selling a late material that was
 *      mis-priced below an early one.
 *   2. Every crafted material is worth more than the sum of its inputs. If that
 *      inverts anywhere, crafting becomes a coin sink and the rational play is
 *      to sell ore and never build a furnace — which would quietly delete the
 *      entire production half of the game.
 */

import type { BiomeId } from './ids/world';
import type { ResourceId } from './ids/resources';
import type { ResourceDef, Tier } from './schema/items';
import type { SpriteName } from '../generated/assets.gen';
import { t } from '../core/types';

/**
 * Compact authoring row. `raw` and `biomes` default to the common case
 * (crafted, available everywhere) so the table below reads as data rather than
 * as boilerplate.
 */
interface ResSpec {
  readonly tier: Tier;
  readonly value: number;
  readonly stack: number;
  readonly sprite: SpriteName;
  /** true for anything picked up in the world; false for crafted intermediates. */
  readonly raw?: boolean;
  /** Empty/omitted = obtainable anywhere. */
  readonly biomes?: readonly BiomeId[];
}

const ALL: readonly BiomeId[] = [];

// ---------------------------------------------------------------------------
// The table
//
// Stack sizes fall by tier: bulk tier-0 material stacks to 999 so early
// gathering never forces an inventory trip, while a tier-5 capstone stacks to
// 50 because carrying fifty of them is already an endgame stockpile.
// ---------------------------------------------------------------------------

const SPECS: Record<ResourceId, ResSpec> = {
  // --- Tier 0: the starting land, harvestable with the basic tool set -------
  wood: { tier: 0, value: 2, stack: 999, sprite: 'res_wood', raw: true, biomes: ALL },
  stone: { tier: 0, value: 2, stack: 999, sprite: 'res_stone', raw: true, biomes: ALL },
  fiber: { tier: 0, value: 3, stack: 999, sprite: 'res_fiber', raw: true, biomes: ALL },
  sand: { tier: 0, value: 4, stack: 999, sprite: 'res_sand', raw: true, biomes: ALL },
  berries: { tier: 0, value: 4, stack: 999, sprite: 'res_berries', raw: true, biomes: ['grass', 'winter'] },
  clay: { tier: 0, value: 5, stack: 999, sprite: 'res_clay', raw: true, biomes: ALL },
  flowers: { tier: 0, value: 5, stack: 999, sprite: 'res_flowers', raw: true, biomes: ['grass', 'desert', 'winter'] },

  // --- Tier 1: first crafted materials, first ores, first crops ------------
  jelly: { tier: 1, value: 6, stack: 999, sprite: 'res_jelly', raw: true, biomes: ALL },
  plank: { tier: 1, value: 8, stack: 500, sprite: 'res_plank' },
  coal: { tier: 1, value: 8, stack: 999, sprite: 'res_coal', raw: true, biomes: ALL },
  bone: { tier: 1, value: 9, stack: 999, sprite: 'res_bone', raw: true, biomes: ALL },
  wheat: { tier: 1, value: 9, stack: 999, sprite: 'res_wheat', raw: true, biomes: ['grass', 'desert'] },
  beet: { tier: 1, value: 10, stack: 999, sprite: 'res_beet', raw: true, biomes: ['grass', 'winter'] },
  copper_ore: { tier: 1, value: 10, stack: 999, sprite: 'res_copper_ore', raw: true, biomes: ALL },
  cactus_fruit: { tier: 1, value: 11, stack: 999, sprite: 'res_cactus_fruit', raw: true, biomes: ['desert'] },
  wheat_seed: { tier: 1, value: 11, stack: 500, sprite: 'res_wheat_seed' },
  brick: { tier: 1, value: 12, stack: 500, sprite: 'res_brick' },
  cotton: { tier: 1, value: 12, stack: 999, sprite: 'res_cotton', raw: true, biomes: ['grass', 'desert'] },
  fish: { tier: 1, value: 12, stack: 999, sprite: 'res_fish', raw: true, biomes: ALL },
  beet_seed: { tier: 1, value: 12, stack: 500, sprite: 'res_beet_seed' },
  hot_pepper: { tier: 1, value: 13, stack: 999, sprite: 'res_hot_pepper', raw: true, biomes: ['desert', 'fire'] },
  glass: { tier: 1, value: 14, stack: 500, sprite: 'res_glass' },
  iron_ore: { tier: 1, value: 14, stack: 999, sprite: 'res_iron_ore', raw: true, biomes: ALL },
  lavender: { tier: 1, value: 14, stack: 999, sprite: 'res_lavender', raw: true, biomes: ['winter'] },
  cotton_seed: { tier: 1, value: 14, stack: 500, sprite: 'res_cotton_seed' },

  // --- Tier 2: the furnace economy -----------------------------------------
  pumpkin_seed: { tier: 2, value: 16, stack: 500, sprite: 'res_pumpkin_seed' },
  paper: { tier: 2, value: 20, stack: 500, sprite: 'res_paper' },
  pumpkin: { tier: 2, value: 22, stack: 999, sprite: 'res_pumpkin', raw: true, biomes: ['grass'] },
  squid: { tier: 2, value: 24, stack: 999, sprite: 'res_squid', raw: true, biomes: ALL },
  thread: { tier: 2, value: 30, stack: 500, sprite: 'res_thread' },
  silver_ore: { tier: 2, value: 30, stack: 999, sprite: 'res_silver_ore', raw: true, biomes: ['winter', 'graveyard'] },
  copper_bar: { tier: 2, value: 34, stack: 200, sprite: 'res_copper_bar' },
  iron_bar: { tier: 2, value: 44, stack: 200, sprite: 'res_iron_bar' },
  gold_ore: { tier: 2, value: 45, stack: 999, sprite: 'res_gold_ore', raw: true, biomes: ['desert', 'winter', 'graveyard'] },
  crystal: { tier: 2, value: 60, stack: 999, sprite: 'res_crystal', raw: true, biomes: ['winter', 'graveyard'] },
  silver_bar: { tier: 2, value: 75, stack: 200, sprite: 'res_silver_bar' },
  cloth: { tier: 2, value: 100, stack: 200, sprite: 'res_cloth' },
  gold_bar: { tier: 2, value: 105, stack: 200, sprite: 'res_gold_bar' },

  // --- Tier 3: steel, gems and the biome-gated reagents --------------------
  jellyfish: { tier: 3, value: 55, stack: 999, sprite: 'res_jellyfish', raw: true, biomes: ALL },
  nightshade_seed: { tier: 3, value: 60, stack: 500, sprite: 'res_nightshade_seed' },
  plastic: { tier: 3, value: 70, stack: 200, sprite: 'res_plastic' },
  ectoplasm: { tier: 3, value: 80, stack: 999, sprite: 'res_ectoplasm', raw: true, biomes: ['graveyard', 'void'] },
  cinderbloom: { tier: 3, value: 85, stack: 999, sprite: 'res_cinderbloom', raw: true, biomes: ['fire'] },
  nightshade: { tier: 3, value: 90, stack: 999, sprite: 'res_nightshade', raw: true, biomes: ['graveyard'] },
  demon_horn: { tier: 3, value: 95, stack: 999, sprite: 'res_demon_horn', raw: true, biomes: ['fire', 'void'] },
  steel_bar: { tier: 3, value: 130, stack: 200, sprite: 'res_steel_bar' },
  uranium: { tier: 3, value: 150, stack: 200, sprite: 'res_uranium', raw: true, biomes: ['fire', 'void'] },
  leather: { tier: 3, value: 170, stack: 200, sprite: 'res_leather' },
  mithril_ore: { tier: 3, value: 180, stack: 999, sprite: 'res_mithril_ore', raw: true, biomes: ['graveyard', 'fire'] },
  ruby: { tier: 3, value: 200, stack: 100, sprite: 'res_ruby', raw: true, biomes: ALL },
  emerald: { tier: 3, value: 200, stack: 100, sprite: 'res_emerald', raw: true, biomes: ALL },
  topaz: { tier: 3, value: 220, stack: 100, sprite: 'res_topaz', raw: true, biomes: ALL },
  amethyst: { tier: 3, value: 260, stack: 100, sprite: 'res_amethyst', raw: true, biomes: ALL },

  // --- Tier 4: industry, royalty and the void's raw materials --------------
  fiberglass: { tier: 4, value: 240, stack: 200, sprite: 'res_fiberglass' },
  voidstone: { tier: 4, value: 300, stack: 200, sprite: 'res_voidstone', raw: true, biomes: ['void'] },
  electronics: { tier: 4, value: 320, stack: 200, sprite: 'res_electronics' },
  void_shard: { tier: 4, value: 350, stack: 200, sprite: 'res_void_shard', raw: true, biomes: ['void'] },
  void_rose: { tier: 4, value: 400, stack: 200, sprite: 'res_void_rose', raw: true, biomes: ['void'] },
  mithril_bar: { tier: 4, value: 420, stack: 100, sprite: 'res_mithril_bar' },
  onyx_relic: { tier: 4, value: 500, stack: 100, sprite: 'res_onyx_relic', raw: true, biomes: ['fire', 'void'] },
  royal_cloth: { tier: 4, value: 700, stack: 100, sprite: 'res_royal_cloth' },
  royal_steel: { tier: 4, value: 800, stack: 100, sprite: 'res_royal_steel' },
  nuclear_machinery: { tier: 4, value: 1100, stack: 100, sprite: 'res_nuclear_machinery' },

  // --- Tier 5: the four capstones ------------------------------------------
  spirit_orb: { tier: 5, value: 1300, stack: 50, sprite: 'res_spirit_orb' },
  nuclear_fuel_cell: { tier: 5, value: 2200, stack: 50, sprite: 'res_nuclear_fuel_cell' },
  void_steel: { tier: 5, value: 3200, stack: 50, sprite: 'res_void_steel' },
  cosmic_steel: { tier: 5, value: 5800, stack: 50, sprite: 'res_cosmic_steel' },
};

function toDef(id: ResourceId, s: ResSpec): ResourceDef {
  return {
    id,
    sprite: s.sprite,
    tier: s.tier,
    value: s.value,
    stack: s.stack,
    isRaw: s.raw === true,
    biomes: s.biomes ?? ALL,
    name: t(`res.${id}.name`),
    desc: t(`res.${id}.desc`),
  };
}

export const RESOURCES: Record<ResourceId, ResourceDef> = Object.fromEntries(
  (Object.keys(SPECS) as ResourceId[]).map((id) => [id, toDef(id, SPECS[id])]),
) as Record<ResourceId, ResourceDef>;

// ---------------------------------------------------------------------------
// Tiny lookups. Deliberately not "logic" — no caller should re-derive these.
// ---------------------------------------------------------------------------

export function resourceValue(id: ResourceId): number {
  return RESOURCES[id].value;
}

export function isRawResource(id: ResourceId): boolean {
  return RESOURCES[id].isRaw;
}

/** Every raw resource, in table order. The seed set of the closure proof. */
export const RAW_RESOURCE_IDS: readonly ResourceId[] = (Object.keys(SPECS) as ResourceId[]).filter(
  (id) => SPECS[id].raw === true,
);

/** Everything that must be produced by a recipe for the game to be completable. */
export const CRAFTED_RESOURCE_IDS: readonly ResourceId[] = (Object.keys(SPECS) as ResourceId[]).filter(
  (id) => SPECS[id].raw !== true,
);
