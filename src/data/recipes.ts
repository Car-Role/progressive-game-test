/**
 * Every recipe in the game, keyed by a free-form stable id.
 *
 * Design rules this table follows, all of them checked by `recipes.test.ts`:
 *
 *   - **One crafting mechanism.** Smelting is not special. An ore-to-bar recipe
 *     is an ordinary `RecipeDef` with `station: 'furnace'`, so there is one
 *     queue, one cost check, one XP path and one set of tests for the entire
 *     production game.
 *   - **Closure.** Every non-raw resource, every tool, every weapon and every
 *     structure is reachable by forward-chaining from raw drops. The closure
 *     proof is *station-aware*: a recipe only counts as craftable once the
 *     station it runs at has itself become buildable. That is what catches the
 *     subtle deadlock where, say, the Factory's build cost includes Electronics
 *     — an item only the Factory can make.
 *   - **Costs grow in breadth, not magnitude.** A late recipe asks for more
 *     *kinds* of input, not absurd quantities. Runaway late-game cost is the
 *     specific failure this project exists to avoid, so no recipe in this file
 *     asks for more than ~30 of anything.
 *   - **The five elemental rods have no recipe.** They are dungeon completion
 *     rewards; a test asserts their absence so a future author cannot quietly
 *     make them craftable and delete the reason to run a dungeon.
 *
 * Structure recipes carry an EMPTY `outputs` array. A `StructureId` is not an
 * `ItemId` — placing a building is not putting an item in a bag — so the built
 * thing is identified by the recipe id (`build_<structureId>`) and its
 * `group: 'structure'`, rather than by a fictitious item.
 */

import type { ItemId } from './ids';
import type { SkillId } from './ids/skills';
import type { StructureId } from './ids/world';
import type { CraftStation } from './ids/world';
import type { RecipeDef } from './schema/items';
import { STRUCTURE_IDS } from './ids/world';
import { BALANCE } from './balance';
import { secondsToTicks } from '../core/System';
import { t } from '../core/types';

type Pair = readonly [ItemId, number];

interface RSpec {
  readonly station: CraftStation;
  readonly in: readonly Pair[];
  readonly out?: readonly Pair[];
  readonly ticks: number;
  readonly xp: number;
  readonly skill?: SkillId;
  readonly group: RecipeDef['group'];
}

const SMELT = BALANCE.production.smeltTicks;
const s = secondsToTicks;

// ---------------------------------------------------------------------------
// Hand — the bootstrap set.
//
// Everything here costs only tier-0 material that a fresh player can gather
// with bare hands, so the first minute of a new world is: pick fiber, punch a
// bush, make an axe, make a pickaxe. No station, no skill, no coins.
// ---------------------------------------------------------------------------

const HAND: Record<string, RSpec> = {
  plank: { station: 'hand', in: [['wood', 2]], out: [['plank', 1]], ticks: 0, xp: 2, group: 'material' },

  craft_pickaxe_basic: {
    station: 'hand', in: [['wood', 3], ['stone', 5]], out: [['pickaxe_basic', 1]],
    ticks: 0, xp: 6, group: 'tool',
  },
  craft_axe_basic: {
    station: 'hand', in: [['wood', 4], ['stone', 3]], out: [['axe_basic', 1]],
    ticks: 0, xp: 6, group: 'tool',
  },
  craft_shovel_basic: {
    station: 'hand', in: [['wood', 3], ['stone', 2]], out: [['shovel_basic', 1]],
    ticks: 0, xp: 6, group: 'tool',
  },
  craft_fishing_rod_basic: {
    station: 'hand', in: [['wood', 4], ['fiber', 4]], out: [['fishing_rod_basic', 1]],
    ticks: 0, xp: 6, group: 'tool',
  },
  craft_sword_basic: {
    station: 'hand', in: [['wood', 2], ['stone', 6]], out: [['sword_basic', 1]],
    ticks: 0, xp: 6, group: 'weapon',
  },
  craft_bow_basic: {
    station: 'hand', in: [['wood', 5], ['fiber', 6]], out: [['bow_basic', 1]],
    ticks: 0, xp: 6, group: 'weapon',
  },
};

// ---------------------------------------------------------------------------
// Furnace — ores to bars, stone to brick, sand to glass.
//
// Every bar costs coal, which is the reason Geology (coal from ore rock) is a
// meaningfully strong early skill rather than a curiosity.
// ---------------------------------------------------------------------------

const FURNACE: Record<string, RSpec> = {
  fire_brick: {
    station: 'furnace', in: [['stone', 3], ['clay', 1]], out: [['brick', 1]],
    ticks: SMELT, xp: 4, group: 'material',
  },
  melt_glass: {
    station: 'furnace', in: [['sand', 3]], out: [['glass', 1]],
    ticks: SMELT, xp: 4, group: 'material',
  },
  smelt_copper_bar: {
    station: 'furnace', in: [['copper_ore', 2], ['coal', 1]], out: [['copper_bar', 1]],
    ticks: SMELT, xp: 6, skill: 'smelting', group: 'material',
  },
  smelt_iron_bar: {
    station: 'furnace', in: [['iron_ore', 2], ['coal', 1]], out: [['iron_bar', 1]],
    ticks: SMELT, xp: 8, skill: 'smelting', group: 'material',
  },
  smelt_silver_bar: {
    station: 'furnace', in: [['silver_ore', 2], ['coal', 1]], out: [['silver_bar', 1]],
    ticks: Math.round(SMELT * 1.25), xp: 12, skill: 'smelting', group: 'material',
  },
  smelt_gold_bar: {
    station: 'furnace', in: [['gold_ore', 2], ['coal', 1]], out: [['gold_bar', 1]],
    ticks: Math.round(SMELT * 1.5), xp: 16, skill: 'smelting', group: 'material',
  },
  smelt_steel_bar: {
    station: 'furnace', in: [['iron_bar', 2], ['coal', 2]], out: [['steel_bar', 1]],
    ticks: Math.round(SMELT * 1.75), xp: 20, skill: 'smelting', group: 'material',
  },
  smelt_mithril_bar: {
    station: 'furnace', in: [['mithril_ore', 2], ['coal', 2]], out: [['mithril_bar', 1]],
    ticks: SMELT * 2, xp: 34, skill: 'smelting', group: 'material',
  },
  forge_royal_steel: {
    station: 'furnace', in: [['steel_bar', 2], ['gold_bar', 2], ['ruby', 1]], out: [['royal_steel', 1]],
    ticks: SMELT * 3, xp: 55, skill: 'jewelry', group: 'material',
  },
};

// ---------------------------------------------------------------------------
// Forge — every tool and weapon tier.
//
// Upgrades do NOT consume the previous tier. Consuming it would make a tool a
// single fragile line of custody in a co-op game where two players share a
// chest; keeping old tiers also lets a player hand a spare down to a newcomer.
//
// Each tier introduces one new *ingredient family* rather than multiplying the
// last tier's quantities: slimy adds jelly, bone adds bone, fiery adds fire-
// biome flora, and so on. That keeps the cost curve legible.
// ---------------------------------------------------------------------------

const FORGE: Record<string, RSpec> = {
  // --- Pickaxes ------------------------------------------------------------
  craft_pickaxe_slimy: {
    station: 'forge', in: [['copper_bar', 4], ['jelly', 8], ['plank', 2]], out: [['pickaxe_slimy', 1]],
    ticks: s(3), xp: 20, skill: 'craftsmanship', group: 'tool',
  },
  craft_pickaxe_bone: {
    station: 'forge', in: [['iron_bar', 5], ['bone', 12], ['plank', 3]], out: [['pickaxe_bone', 1]],
    ticks: s(4), xp: 30, skill: 'craftsmanship', group: 'tool',
  },
  craft_pickaxe_fiery: {
    station: 'forge', in: [['steel_bar', 5], ['hot_pepper', 10], ['cinderbloom', 6]], out: [['pickaxe_fiery', 1]],
    ticks: s(5), xp: 45, skill: 'craftsmanship', group: 'tool',
  },
  craft_pickaxe_crystal: {
    station: 'forge', in: [['silver_bar', 6], ['crystal', 10], ['steel_bar', 3]], out: [['pickaxe_crystal', 1]],
    ticks: s(6), xp: 60, skill: 'craftsmanship', group: 'tool',
  },
  craft_pickaxe_demon: {
    station: 'forge', in: [['gold_bar', 6], ['demon_horn', 10], ['steel_bar', 5]], out: [['pickaxe_demon', 1]],
    ticks: s(7), xp: 80, skill: 'craftsmanship', group: 'tool',
  },
  craft_pickaxe_nuclear: {
    station: 'forge', in: [['mithril_bar', 5], ['nuclear_fuel_cell', 1], ['electronics', 4]],
    out: [['pickaxe_nuclear', 1]], ticks: s(9), xp: 110, skill: 'nuclear', group: 'tool',
  },
  craft_pickaxe_void: {
    station: 'forge', in: [['void_steel', 3], ['mithril_bar', 4], ['void_shard', 8]], out: [['pickaxe_void', 1]],
    ticks: s(11), xp: 140, skill: 'thaumaturgy', group: 'tool',
  },
  craft_pickaxe_cosmic: {
    station: 'forge', in: [['cosmic_steel', 3], ['void_steel', 2], ['spirit_orb', 1]], out: [['pickaxe_cosmic', 1]],
    ticks: s(13), xp: 180, skill: 'thaumaturgy', group: 'tool',
  },
  craft_pickaxe_obliterator: {
    station: 'forge',
    in: [['cosmic_steel', 5], ['spirit_orb', 3], ['onyx_relic', 4], ['royal_steel', 2]],
    out: [['pickaxe_obliterator', 1]], ticks: s(16), xp: 240, skill: 'thaumaturgy', group: 'tool',
  },

  // --- Axes ----------------------------------------------------------------
  craft_axe_iron: {
    station: 'forge', in: [['iron_bar', 4], ['plank', 3]], out: [['axe_iron', 1]],
    ticks: s(3), xp: 20, skill: 'craftsmanship', group: 'tool',
  },
  craft_axe_steel: {
    station: 'forge', in: [['steel_bar', 5], ['plank', 4], ['leather', 2]], out: [['axe_steel', 1]],
    ticks: s(5), xp: 50, skill: 'craftsmanship', group: 'tool',
  },
  craft_axe_mithril: {
    station: 'forge', in: [['mithril_bar', 5], ['royal_steel', 1], ['plank', 6]], out: [['axe_mithril', 1]],
    ticks: s(8), xp: 95, skill: 'craftsmanship', group: 'tool',
  },

  // --- Shovels -------------------------------------------------------------
  craft_shovel_iron: {
    station: 'forge', in: [['iron_bar', 3], ['plank', 3]], out: [['shovel_iron', 1]],
    ticks: s(3), xp: 18, skill: 'craftsmanship', group: 'tool',
  },
  craft_shovel_steel: {
    station: 'forge', in: [['steel_bar', 4], ['plank', 4], ['leather', 2]], out: [['shovel_steel', 1]],
    ticks: s(5), xp: 46, skill: 'craftsmanship', group: 'tool',
  },

  // --- Fishing rods --------------------------------------------------------
  craft_fishing_rod_steel: {
    station: 'forge', in: [['steel_bar', 3], ['thread', 6], ['plank', 4]], out: [['fishing_rod_steel', 1]],
    ticks: s(5), xp: 44, skill: 'fishing', group: 'tool',
  },

  // --- Swords --------------------------------------------------------------
  craft_sword_bone: {
    station: 'forge', in: [['copper_bar', 3], ['bone', 10], ['plank', 2]], out: [['sword_bone', 1]],
    ticks: s(3), xp: 20, skill: 'craftsmanship', group: 'weapon',
  },
  craft_sword_golden: {
    station: 'forge', in: [['gold_bar', 5], ['iron_bar', 3], ['plank', 2]], out: [['sword_golden', 1]],
    ticks: s(4), xp: 35, skill: 'craftsmanship', group: 'weapon',
  },
  craft_sword_druid: {
    station: 'forge', in: [['silver_bar', 4], ['flowers', 20], ['lavender', 8], ['plank', 3]],
    out: [['sword_druid', 1]], ticks: s(5), xp: 50, skill: 'craftsmanship', group: 'weapon',
  },
  craft_sword_crystal: {
    station: 'forge', in: [['crystal', 12], ['silver_bar', 5], ['steel_bar', 4]], out: [['sword_crystal', 1]],
    ticks: s(6), xp: 68, skill: 'craftsmanship', group: 'weapon',
  },
  craft_sword_demon: {
    station: 'forge', in: [['demon_horn', 12], ['gold_bar', 6], ['steel_bar', 6]], out: [['sword_demon', 1]],
    ticks: s(7), xp: 88, skill: 'craftsmanship', group: 'weapon',
  },
  craft_sword_nuclear: {
    station: 'forge', in: [['nuclear_fuel_cell', 1], ['mithril_bar', 5], ['electronics', 3]],
    out: [['sword_nuclear', 1]], ticks: s(9), xp: 115, skill: 'nuclear', group: 'weapon',
  },
  craft_sword_void: {
    station: 'forge', in: [['void_steel', 3], ['void_shard', 10], ['mithril_bar', 4]], out: [['sword_void', 1]],
    ticks: s(11), xp: 145, skill: 'thaumaturgy', group: 'weapon',
  },
  craft_sword_cosmic: {
    station: 'forge', in: [['cosmic_steel', 3], ['spirit_orb', 2], ['void_steel', 2]], out: [['sword_cosmic', 1]],
    ticks: s(13), xp: 185, skill: 'thaumaturgy', group: 'weapon',
  },

  // --- Bows ----------------------------------------------------------------
  craft_bow_bone: {
    station: 'forge', in: [['bone', 12], ['fiber', 20], ['plank', 3]], out: [['bow_bone', 1]],
    ticks: s(3), xp: 20, skill: 'craftsmanship', group: 'weapon',
  },
  craft_bow_skull: {
    station: 'forge', in: [['bone', 20], ['iron_bar', 4], ['ectoplasm', 4], ['thread', 8]],
    out: [['bow_skull', 1]], ticks: s(5), xp: 48, skill: 'craftsmanship', group: 'weapon',
  },
  craft_bow_crystal: {
    station: 'forge', in: [['crystal', 12], ['silver_bar', 4], ['thread', 10]], out: [['bow_crystal', 1]],
    ticks: s(6), xp: 66, skill: 'craftsmanship', group: 'weapon',
  },
  craft_bow_demon: {
    station: 'forge', in: [['demon_horn', 12], ['steel_bar', 5], ['cloth', 6]], out: [['bow_demon', 1]],
    ticks: s(7), xp: 86, skill: 'craftsmanship', group: 'weapon',
  },
  craft_bow_nuclear: {
    station: 'forge', in: [['nuclear_fuel_cell', 1], ['mithril_bar', 4], ['fiberglass', 4]],
    out: [['bow_nuclear', 1]], ticks: s(9), xp: 112, skill: 'nuclear', group: 'weapon',
  },
  craft_bow_void: {
    station: 'forge', in: [['void_steel', 3], ['void_shard', 10], ['royal_cloth', 2]], out: [['bow_void', 1]],
    ticks: s(11), xp: 142, skill: 'thaumaturgy', group: 'weapon',
  },
  craft_bow_cosmic: {
    station: 'forge', in: [['cosmic_steel', 3], ['spirit_orb', 2], ['void_rose', 6]], out: [['bow_cosmic', 1]],
    ticks: s(13), xp: 182, skill: 'thaumaturgy', group: 'weapon',
  },

  // --- Amulets -------------------------------------------------------------
  craft_amulet_copper: {
    station: 'forge', in: [['copper_bar', 6], ['thread', 4], ['topaz', 1]], out: [['amulet_copper', 1]],
    ticks: s(4), xp: 30, skill: 'jewelry', group: 'gear',
  },
  craft_amulet_gold: {
    station: 'forge', in: [['gold_bar', 6], ['silver_bar', 4], ['emerald', 2]], out: [['amulet_gold', 1]],
    ticks: s(6), xp: 70, skill: 'jewelry', group: 'gear',
  },
  craft_amulet_cosmic: {
    station: 'forge', in: [['cosmic_steel', 2], ['spirit_orb', 1], ['amethyst', 4], ['royal_steel', 1]],
    out: [['amulet_cosmic', 1]], ticks: s(12), xp: 175, skill: 'jewelry', group: 'gear',
  },
};

// ---------------------------------------------------------------------------
// Windmill — threshing and milling.
//
// Seeds come from crops, not the reverse: wild plants drop the occasional crop,
// the windmill turns one crop into two seeds, and farming compounds from there.
// That makes the first plot a decision the player earns rather than a purchase.
// ---------------------------------------------------------------------------

const WINDMILL: Record<string, RSpec> = {
  mill_wheat_seed: {
    station: 'windmill', in: [['wheat', 1]], out: [['wheat_seed', 2]],
    ticks: s(2), xp: 3, skill: 'farming', group: 'material',
  },
  mill_beet_seed: {
    station: 'windmill', in: [['beet', 1]], out: [['beet_seed', 2]],
    ticks: s(2), xp: 3, skill: 'farming', group: 'material',
  },
  mill_cotton_seed: {
    station: 'windmill', in: [['cotton', 1]], out: [['cotton_seed', 2]],
    ticks: s(2), xp: 4, skill: 'farming', group: 'material',
  },
  mill_pumpkin_seed: {
    station: 'windmill', in: [['pumpkin', 1]], out: [['pumpkin_seed', 2]],
    ticks: s(2), xp: 5, skill: 'farming', group: 'material',
  },
  mill_nightshade_seed: {
    station: 'windmill', in: [['nightshade', 1]], out: [['nightshade_seed', 2]],
    ticks: s(3), xp: 12, skill: 'agriculture', group: 'material',
  },
  bake_bread: {
    station: 'windmill', in: [['wheat', 4]], out: [['bread', 1]],
    ticks: s(4), xp: 8, skill: 'cooking', group: 'consumable',
  },
  press_sugar: {
    station: 'windmill', in: [['beet', 3]], out: [['sugar', 1]],
    ticks: s(3), xp: 7, skill: 'cooking', group: 'consumable',
  },
};

// ---------------------------------------------------------------------------
// Sewing station — the cloth chain and every worn accessory that is not metal.
// ---------------------------------------------------------------------------

const SEWING: Record<string, RSpec> = {
  spin_thread: {
    station: 'sewing_station', in: [['cotton', 2]], out: [['thread', 1]],
    ticks: s(2), xp: 5, skill: 'sewing', group: 'material',
  },
  weave_cloth: {
    station: 'sewing_station', in: [['thread', 3]], out: [['cloth', 1]],
    ticks: s(3), xp: 12, skill: 'sewing', group: 'material',
  },
  tan_leather: {
    station: 'sewing_station', in: [['cloth', 1], ['jelly', 3]], out: [['leather', 1]],
    ticks: s(4), xp: 18, skill: 'sewing', group: 'material',
  },
  weave_royal_cloth: {
    station: 'sewing_station', in: [['cloth', 3], ['gold_bar', 1], ['emerald', 1]], out: [['royal_cloth', 1]],
    ticks: s(8), xp: 60, skill: 'textiles', group: 'material',
  },

  craft_backpack_leather: {
    station: 'sewing_station', in: [['leather', 4], ['thread', 6]], out: [['backpack_leather', 1]],
    ticks: s(4), xp: 25, skill: 'sewing', group: 'gear',
  },
  craft_backpack_cloth: {
    station: 'sewing_station', in: [['cloth', 6], ['leather', 3], ['thread', 8]], out: [['backpack_cloth', 1]],
    ticks: s(5), xp: 45, skill: 'sewing', group: 'gear',
  },
  craft_backpack_steel: {
    station: 'sewing_station', in: [['steel_bar', 4], ['cloth', 8], ['leather', 4]], out: [['backpack_steel', 1]],
    ticks: s(7), xp: 70, skill: 'textiles', group: 'gear',
  },
  craft_backpack_royal: {
    station: 'sewing_station', in: [['royal_cloth', 3], ['steel_bar', 4], ['gold_bar', 2]],
    out: [['backpack_royal', 1]], ticks: s(9), xp: 110, skill: 'textiles', group: 'gear',
  },
  craft_backpack_robotic: {
    station: 'sewing_station',
    in: [['royal_cloth', 4], ['electronics', 4], ['fiberglass', 3], ['plastic', 4]],
    out: [['backpack_robotic', 1]], ticks: s(12), xp: 165, skill: 'textiles', group: 'gear',
  },

  craft_wallet_leather: {
    station: 'sewing_station', in: [['leather', 3], ['thread', 4]], out: [['wallet_leather', 1]],
    ticks: s(4), xp: 24, skill: 'sewing', group: 'gear',
  },
  craft_wallet_royal: {
    station: 'sewing_station', in: [['royal_cloth', 2], ['gold_bar', 3], ['leather', 4]],
    out: [['wallet_royal', 1]], ticks: s(8), xp: 100, skill: 'textiles', group: 'gear',
  },
  craft_wallet_void: {
    station: 'sewing_station', in: [['royal_cloth', 3], ['void_steel', 1], ['void_shard', 6]],
    out: [['wallet_void', 1]], ticks: s(12), xp: 170, skill: 'textiles', group: 'gear',
  },

  craft_gloves_leather: {
    station: 'sewing_station', in: [['leather', 3], ['cloth', 2]], out: [['gloves_leather', 1]],
    ticks: s(4), xp: 24, skill: 'sewing', group: 'gear',
  },
  craft_gloves_steel: {
    station: 'sewing_station', in: [['steel_bar', 3], ['leather', 4], ['cloth', 3]], out: [['gloves_steel', 1]],
    ticks: s(6), xp: 65, skill: 'textiles', group: 'gear',
  },
  craft_gloves_void: {
    station: 'sewing_station', in: [['void_steel', 1], ['royal_cloth', 2], ['void_shard', 4]],
    out: [['gloves_void', 1]], ticks: s(12), xp: 168, skill: 'textiles', group: 'gear',
  },

  craft_boots_leather: {
    station: 'sewing_station', in: [['leather', 4], ['cloth', 2]], out: [['boots_leather', 1]],
    ticks: s(4), xp: 24, skill: 'sewing', group: 'gear',
  },
  craft_boots_steel: {
    station: 'sewing_station', in: [['steel_bar', 3], ['leather', 5], ['cloth', 3]], out: [['boots_steel', 1]],
    ticks: s(6), xp: 65, skill: 'textiles', group: 'gear',
  },
  craft_boots_void: {
    station: 'sewing_station', in: [['void_steel', 1], ['royal_cloth', 2], ['void_rose', 4]],
    out: [['boots_void', 1]], ticks: s(12), xp: 168, skill: 'textiles', group: 'gear',
  },
};

// ---------------------------------------------------------------------------
// Inscription table — paper, the seven scrolls, the three books.
//
// Scrolls split across novice/expert deliberately: the three cheap ones are
// utility a mid-game player uses constantly, the four expensive ones consume a
// gem or a capstone and are meant to be saved.
// ---------------------------------------------------------------------------

const INSCRIPTION: Record<string, RSpec> = {
  make_paper: {
    station: 'inscription_table', in: [['plank', 1], ['fiber', 3]], out: [['paper', 2]],
    ticks: s(2), xp: 6, skill: 'inscription', group: 'material',
  },
  scroll_sage: {
    station: 'inscription_table', in: [['paper', 4], ['flowers', 6]], out: [['sage_scroll', 1]],
    ticks: s(4), xp: 20, skill: 'novice_scrolls', group: 'consumable',
  },
  scroll_builder: {
    station: 'inscription_table', in: [['paper', 4], ['plank', 6], ['stone', 10]], out: [['builder_scroll', 1]],
    ticks: s(4), xp: 20, skill: 'novice_scrolls', group: 'consumable',
  },
  scroll_druid: {
    station: 'inscription_table', in: [['paper', 4], ['lavender', 4], ['fiber', 10]], out: [['druid_scroll', 1]],
    ticks: s(4), xp: 22, skill: 'novice_scrolls', group: 'consumable',
  },
  scroll_miner: {
    station: 'inscription_table', in: [['paper', 5], ['coal', 8], ['iron_bar', 2]], out: [['miner_scroll', 1]],
    ticks: s(5), xp: 28, skill: 'novice_scrolls', group: 'consumable',
  },
  scroll_wizard: {
    station: 'inscription_table', in: [['paper', 6], ['crystal', 3], ['amethyst', 1]], out: [['wizard_scroll', 1]],
    ticks: s(6), xp: 55, skill: 'expert_scrolls', group: 'consumable',
  },
  scroll_demon: {
    station: 'inscription_table', in: [['paper', 6], ['demon_horn', 4], ['cinderbloom', 4]],
    out: [['demon_scroll', 1]], ticks: s(6), xp: 60, skill: 'expert_scrolls', group: 'consumable',
  },
  scroll_star: {
    station: 'inscription_table', in: [['paper', 8], ['void_shard', 3], ['spirit_orb', 1]],
    out: [['star_scroll', 1]], ticks: s(8), xp: 130, skill: 'expert_scrolls', group: 'consumable',
  },
  craft_book_nature: {
    station: 'inscription_table', in: [['paper', 10], ['leather', 3], ['lavender', 8]], out: [['book_nature', 1]],
    ticks: s(7), xp: 70, skill: 'artistry', group: 'gear',
  },
  craft_book_greed: {
    station: 'inscription_table', in: [['paper', 10], ['leather', 3], ['gold_bar', 4]], out: [['book_greed', 1]],
    ticks: s(7), xp: 75, skill: 'artistry', group: 'gear',
  },
  craft_book_war: {
    station: 'inscription_table', in: [['paper', 10], ['leather', 3], ['demon_horn', 6]], out: [['book_war', 1]],
    ticks: s(7), xp: 80, skill: 'artistry', group: 'gear',
  },
};

// ---------------------------------------------------------------------------
// Cauldron — the nine potions plus prepared food.
//
// Every potion consumes one Glass as its vial, which is the single line that
// keeps the sand/furnace chain relevant into the late game.
// ---------------------------------------------------------------------------

const CAULDRON: Record<string, RSpec> = {
  brew_healing_potion: {
    station: 'cauldron', in: [['berries', 6], ['flowers', 4], ['glass', 1]], out: [['healing_potion', 1]],
    ticks: s(4), xp: 15, skill: 'novice_potions', group: 'consumable',
  },
  brew_energy_potion: {
    station: 'cauldron', in: [['cactus_fruit', 5], ['berries', 4], ['glass', 1]], out: [['energy_potion', 1]],
    ticks: s(4), xp: 15, skill: 'novice_potions', group: 'consumable',
  },
  brew_wisdom_draught: {
    station: 'cauldron', in: [['lavender', 6], ['crystal', 2], ['glass', 1]], out: [['wisdom_draught', 1]],
    ticks: s(5), xp: 30, skill: 'novice_potions', group: 'consumable',
  },
  brew_liquid_luck: {
    station: 'cauldron', in: [['topaz', 1], ['flowers', 10], ['glass', 1]], out: [['liquid_luck', 1]],
    ticks: s(6), xp: 55, skill: 'expert_potions', group: 'consumable',
  },
  brew_mandragora: {
    station: 'cauldron', in: [['nightshade', 4], ['fiber', 8], ['glass', 1]], out: [['mandragora', 1]],
    ticks: s(6), xp: 50, skill: 'expert_potions', group: 'consumable',
  },
  brew_thunderstrike: {
    station: 'cauldron', in: [['hot_pepper', 8], ['topaz', 2], ['glass', 1]], out: [['thunderstrike', 1]],
    ticks: s(6), xp: 60, skill: 'expert_potions', group: 'consumable',
  },
  brew_greedy_mixture: {
    station: 'cauldron', in: [['gold_bar', 2], ['emerald', 1], ['glass', 1]], out: [['greedy_mixture', 1]],
    ticks: s(6), xp: 58, skill: 'expert_potions', group: 'consumable',
  },
  brew_dragon_philtre: {
    station: 'cauldron', in: [['cinderbloom', 6], ['demon_horn', 3], ['glass', 1]], out: [['dragon_philtre', 1]],
    ticks: s(7), xp: 70, skill: 'expert_potions', group: 'consumable',
  },
  brew_bloodfury_cocktail: {
    station: 'cauldron', in: [['ectoplasm', 5], ['ruby', 1], ['nightshade', 3], ['glass', 1]],
    out: [['bloodfury_cocktail', 1]], ticks: s(7), xp: 78, skill: 'expert_potions', group: 'consumable',
  },

  cook_meat: {
    station: 'cauldron', in: [['raw_meat', 1]], out: [['cooked_meat', 1]],
    ticks: s(3), xp: 6, skill: 'cooking', group: 'consumable',
  },
  cook_fish: {
    station: 'cauldron', in: [['fish', 1]], out: [['cooked_fish', 1]],
    ticks: s(3), xp: 6, skill: 'cooking', group: 'consumable',
  },
  cook_berry_pie: {
    station: 'cauldron', in: [['berries', 8], ['wheat', 3]], out: [['berry_pie', 1]],
    ticks: s(5), xp: 16, skill: 'cooking', group: 'consumable',
  },
  cook_pumpkin_soup: {
    station: 'cauldron', in: [['pumpkin', 2], ['hot_pepper', 1]], out: [['pumpkin_soup', 1]],
    ticks: s(5), xp: 20, skill: 'cooking', group: 'consumable',
  },
  cook_fortune_cookie: {
    station: 'cauldron', in: [['wheat', 4], ['sugar', 2], ['paper', 1]], out: [['fortune_cookie', 1]],
    ticks: s(6), xp: 34, skill: 'voracity', group: 'consumable',
  },
};

// ---------------------------------------------------------------------------
// Sigil maker — the two optional bosses.
// ---------------------------------------------------------------------------

const SIGIL: Record<string, RSpec> = {
  craft_slime_sigil: {
    station: 'sigil_maker', in: [['jelly', 20], ['bone', 10], ['gold_bar', 2]], out: [['slime_sigil', 1]],
    ticks: s(6), xp: 60, skill: 'summoning', group: 'special',
  },
  craft_skull_sigil: {
    station: 'sigil_maker', in: [['bone', 30], ['ectoplasm', 8], ['gold_bar', 3]], out: [['skull_sigil', 1]],
    ticks: s(8), xp: 90, skill: 'summoning', group: 'special',
  },
};

// ---------------------------------------------------------------------------
// Factory — the industrial chain.
//
// Note the Factory's own build cost (below) deliberately excludes Electronics
// and Plastic. A station whose construction requires its own output is an
// unwinnable state, and the closure test is station-aware precisely so that
// mistake fails the build rather than a player's save.
// ---------------------------------------------------------------------------

const FACTORY: Record<string, RSpec> = {
  make_plastic: {
    station: 'factory', in: [['coal', 3], ['glass', 2]], out: [['plastic', 1]],
    ticks: s(5), xp: 30, skill: 'manufacturing', group: 'material',
  },
  make_electronics: {
    station: 'factory', in: [['copper_bar', 3], ['gold_bar', 1], ['plastic', 1]], out: [['electronics', 1]],
    ticks: s(7), xp: 55, skill: 'manufacturing', group: 'material',
  },
  make_fiberglass: {
    station: 'factory', in: [['glass', 3], ['plastic', 2]], out: [['fiberglass', 1]],
    ticks: s(6), xp: 45, skill: 'manufacturing', group: 'material',
  },
  make_nuclear_machinery: {
    station: 'factory', in: [['steel_bar', 3], ['electronics', 1], ['plastic', 2]],
    out: [['nuclear_machinery', 1]], ticks: s(10), xp: 120, skill: 'nuclear', group: 'material',
  },
  make_nuclear_fuel_cell: {
    station: 'factory', in: [['uranium', 4], ['nuclear_machinery', 1], ['glass', 2]],
    out: [['nuclear_fuel_cell', 1]], ticks: s(14), xp: 200, skill: 'nuclear', group: 'material',
  },
};

// ---------------------------------------------------------------------------
// Spirit forge — the three arcane capstones.
// ---------------------------------------------------------------------------

const SPIRIT_FORGE: Record<string, RSpec> = {
  bind_spirit_orb: {
    station: 'spirit_forge', in: [['ectoplasm', 6], ['gold_bar', 2], ['amethyst', 1]], out: [['spirit_orb', 1]],
    ticks: s(10), xp: 140, skill: 'thaumaturgy', group: 'material',
  },
  forge_void_steel: {
    station: 'spirit_forge', in: [['void_shard', 4], ['steel_bar', 4], ['voidstone', 2]], out: [['void_steel', 1]],
    ticks: s(14), xp: 190, skill: 'thaumaturgy', group: 'material',
  },
  forge_cosmic_steel: {
    station: 'spirit_forge', in: [['void_steel', 1], ['mithril_bar', 2], ['spirit_orb', 1]],
    out: [['cosmic_steel', 1]], ticks: s(18), xp: 260, skill: 'thaumaturgy', group: 'material',
  },
};

// ---------------------------------------------------------------------------
// Structures
//
// Typed `Record<StructureId, ...>` so the compiler requires a build cost for
// every structure in the vocabulary. No structure can be added to the game and
// then quietly be unbuildable.
//
// Costs obey two constraints beyond the usual curve:
//   - A production station never requires its own output (see Factory above).
//   - The Portal never requires void material, because void material is only
//     obtainable *through* the Portal.
// ---------------------------------------------------------------------------

interface BuildSpec {
  readonly in: readonly Pair[];
  readonly xp: number;
  readonly skill?: SkillId;
}

const STRUCTURE_COSTS: Record<StructureId, BuildSpec> = {
  // Production
  furnace: { in: [['stone', 20], ['wood', 10], ['clay', 5]], xp: 12 },
  forge: { in: [['brick', 12], ['iron_bar', 4], ['plank', 10]], xp: 30, skill: 'craftsmanship' },
  windmill: { in: [['plank', 20], ['stone', 15], ['iron_bar', 4]], xp: 32, skill: 'farming' },
  sewing_station: { in: [['plank', 14], ['fiber', 24], ['wood', 10]], xp: 28, skill: 'sewing' },
  inscription_table: { in: [['plank', 16], ['glass', 4], ['fiber', 20]], xp: 34, skill: 'inscription' },
  cauldron: { in: [['brick', 14], ['iron_bar', 6], ['bone', 8]], xp: 36, skill: 'alchemy' },
  sigil_maker: { in: [['brick', 16], ['gold_bar', 4], ['bone', 12], ['ectoplasm', 4]], xp: 70, skill: 'summoning' },
  factory: { in: [['brick', 30], ['steel_bar', 12], ['glass', 10], ['gold_bar', 4]], xp: 110, skill: 'manufacturing' },
  spirit_forge: { in: [['brick', 24], ['mithril_bar', 6], ['ectoplasm', 12], ['amethyst', 4]], xp: 150, skill: 'thaumaturgy' },

  // Automation
  mining_rod: { in: [['iron_bar', 8], ['plank', 10], ['stone', 20]], xp: 40, skill: 'machinery' },
  fish_trap: { in: [['plank', 12], ['fiber', 20], ['iron_bar', 2]], xp: 26, skill: 'fishing' },
  offshore_drill: { in: [['steel_bar', 10], ['plank', 16], ['glass', 6]], xp: 80, skill: 'drilling' },
  quarry: { in: [['brick', 20], ['steel_bar', 8], ['plank', 12]], xp: 75, skill: 'drilling' },
  droid: { in: [['electronics', 6], ['steel_bar', 10], ['plastic', 8], ['glass', 4]], xp: 130, skill: 'automation' },
  ballista: { in: [['plank', 20], ['iron_bar', 8], ['thread', 10]], xp: 45, skill: 'ballistics' },

  // Economy
  market: { in: [['plank', 18], ['brick', 10], ['cloth', 6]], xp: 40, skill: 'trade' },
  bank: { in: [['brick', 20], ['gold_bar', 6], ['glass', 8]], xp: 70, skill: 'banking' },
  slot_machine: { in: [['plank', 14], ['gold_bar', 4], ['glass', 6], ['electronics', 2]], xp: 90, skill: 'gambling' },
  vault: { in: [['steel_bar', 12], ['brick', 24], ['gold_bar', 8]], xp: 105, skill: 'treasury' },

  // Utility
  lighthouse: { in: [['brick', 24], ['glass', 10], ['plank', 16]], xp: 85, skill: 'optics' },
  power_plant: { in: [['steel_bar', 16], ['electronics', 8], ['nuclear_machinery', 1], ['brick', 20]], xp: 200, skill: 'nuclear' },
  brazier: { in: [['brick', 6], ['coal', 6], ['iron_bar', 2]], xp: 14 },
  torch: { in: [['wood', 2], ['coal', 1]], xp: 3 },
  sprinkler: { in: [['iron_bar', 4], ['glass', 3], ['plank', 4]], xp: 30, skill: 'agriculture' },
  spike_trap: { in: [['iron_bar', 3], ['wood', 4]], xp: 16, skill: 'combat' },
  fence: { in: [['plank', 2]], xp: 2, skill: 'carpentry' },
  bridge: { in: [['plank', 4], ['stone', 2]], xp: 3, skill: 'carpentry' },
  landfill: { in: [['stone', 6], ['clay', 4], ['sand', 6]], xp: 6, skill: 'masonry' },
  flag: { in: [['plank', 2], ['cloth', 1]], xp: 8, skill: 'colonization' },

  // Special
  shrine: { in: [['brick', 16], ['gold_bar', 4], ['crystal', 6]], xp: 75, skill: 'faith' },
  portal: { in: [['brick', 20], ['mithril_bar', 4], ['amethyst', 4], ['ectoplasm', 10]], xp: 180, skill: 'thaumaturgy' },
  museum: { in: [['brick', 30], ['plank', 24], ['glass', 12], ['gold_bar', 4]], xp: 120, skill: 'artistry' },
  storage_chest: { in: [['plank', 8], ['iron_bar', 2]], xp: 12, skill: 'storage' },
  bed: { in: [['plank', 10], ['cloth', 6], ['fiber', 10]], xp: 20, skill: 'carpentry' },
  plot: { in: [['wood', 4], ['fiber', 6]], xp: 6, skill: 'farming' },
};

/** `build_<structureId>` for every structure. Placement is instant. */
const STRUCTURES: Record<string, RSpec> = Object.fromEntries(
  STRUCTURE_IDS.map((id) => {
    const cost = STRUCTURE_COSTS[id];
    const spec: RSpec = {
      station: 'hand',
      in: cost.in,
      out: [],
      ticks: 0,
      xp: cost.xp,
      skill: cost.skill,
      group: 'structure',
    };
    return [`build_${id}`, spec];
  }),
);

// ---------------------------------------------------------------------------
// Assembly
// ---------------------------------------------------------------------------

const ALL_SPECS: Record<string, RSpec> = {
  ...HAND,
  ...FURNACE,
  ...FORGE,
  ...WINDMILL,
  ...SEWING,
  ...INSCRIPTION,
  ...CAULDRON,
  ...SIGIL,
  ...FACTORY,
  ...SPIRIT_FORGE,
  ...STRUCTURES,
};

function toRecipe(id: string, spec: RSpec): RecipeDef {
  return {
    id,
    station: spec.station,
    inputs: spec.in.map(([item, n]) => ({ item, n })),
    outputs: (spec.out ?? []).map(([item, n]) => ({ item, n })),
    ticks: spec.ticks,
    xp: spec.xp,
    unlockedBy: spec.skill,
    group: spec.group,
    name: t(`recipe.${id}.name`),
    desc: t(`recipe.${id}.desc`),
  };
}

export const RECIPES: Record<string, RecipeDef> = Object.fromEntries(
  Object.entries(ALL_SPECS).map(([id, spec]) => [id, toRecipe(id, spec)]),
);

// ---------------------------------------------------------------------------
// Tiny lookups
// ---------------------------------------------------------------------------

export const RECIPE_IDS: readonly string[] = Object.keys(RECIPES);

export function recipesAtStation(station: CraftStation): readonly RecipeDef[] {
  return RECIPE_IDS.map((id) => RECIPES[id]).filter(
    (r): r is RecipeDef => r !== undefined && r.station === station,
  );
}

/** The recipe that produces `item`, if exactly one does. */
export function recipeFor(item: ItemId): RecipeDef | undefined {
  return RECIPE_IDS.map((id) => RECIPES[id]).find(
    (r) => r !== undefined && r.outputs.some((o) => o.item === item),
  );
}

/** `build_<structureId>` — the id convention structures.ts must match. */
export function buildRecipeId(structure: StructureId): string {
  return `build_${structure}`;
}
