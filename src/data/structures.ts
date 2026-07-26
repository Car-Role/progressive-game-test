/**
 * The 35 placeable structures.
 *
 * Three things about this table are deliberate and load-bearing.
 *
 * 1. `refund` is non-optional in `StructureDef` and every entry honours it.
 *    Refusing to let a player demolish a structure — quest structures in
 *    particular — was among the loudest complaints about the game this one
 *    succeeds. There is no "undemolishable" flag here to reach for, so the
 *    complaint cannot recur.
 * 2. Automation is a declarative `AutomationBehavior`, not a per-structure
 *    method. `AutomationSystem` switches over seven kinds; adding an automated
 *    structure is an entry in this file.
 * 3. Auras are `Modifier[]`, so the Power Plant's speed boost aggregates through
 *    the exact same path as a skill or a potion, and gets the same tooltip.
 *
 * SPRITES: the asset pipeline has not yet emitted a `bld_*` domain — there are
 * no building frames in `assets.gen.ts` at all. `SpriteName` is a compile-time
 * gate, so rather than invent names that would fail `tsc`, each structure points
 * at the semantically nearest existing icon frame. When the building atlas
 * lands, this column becomes a mechanical `bld_<id>` rename.
 */

import type { StructureId } from './ids/world';
import type { AoEBuff, AutomationBehavior, StructureDef } from './schema/world';
import type { PlacementRule } from './schema/items';
import { BALANCE } from './balance';
import { t } from '../core/types';

// ---------------------------------------------------------------------------
// Shared placement shapes
// ---------------------------------------------------------------------------

/** The common case: one tile, on owned land, solid. */
const ON_LAND: PlacementRule = {
  on: 'land',
  requiresOwned: true,
  footprint: [1, 1],
  blocksMovement: true,
};

/** Decorative or walk-over pieces: still on owned land, but not solid. */
const ON_LAND_WALKABLE: PlacementRule = {
  on: 'land',
  requiresOwned: true,
  footprint: [1, 1],
  blocksMovement: false,
};

const big = (w: number, h: number): PlacementRule => ({
  on: 'land',
  requiresOwned: true,
  footprint: [w, h],
  blocksMovement: true,
});

// ---------------------------------------------------------------------------
// Shared automation periods
// ---------------------------------------------------------------------------

const PERIOD = BALANCE.production.automationBasePeriodTicks;
const BUFFER = BALANCE.production.defaultBufferCap;

// ---------------------------------------------------------------------------
// Automation behaviours, named so the table below reads as intent
// ---------------------------------------------------------------------------

const MINING_ROD_AUTOMATION: AutomationBehavior = {
  kind: 'harvestNodes',
  nodes: [
    'rock', 'iron_rock', 'gold_rock', 'mithril_rock', 'coal_rock',
    'crystal_rock', 'obsidian_rock', 'void_rock',
  ],
  radius: 3,
  periodTicks: PERIOD,
};

const FISH_TRAP_AUTOMATION: AutomationBehavior = {
  kind: 'generate',
  table: 'loot_fish_trap',
  periodTicks: PERIOD * 2,
};

const OFFSHORE_DRILL_AUTOMATION: AutomationBehavior = {
  kind: 'generate',
  table: 'loot_offshore_drill',
  periodTicks: PERIOD * 3,
};

const QUARRY_AUTOMATION: AutomationBehavior = {
  kind: 'spawnNodes',
  nodes: ['rock', 'iron_rock', 'coal_rock'],
  radius: 4,
  periodTicks: PERIOD * 4,
  maxNodes: 6,
};

const DROID_AUTOMATION: AutomationBehavior = {
  kind: 'collect',
  radius: 6,
  periodTicks: Math.round(PERIOD / 2),
};

const BALLISTA_AUTOMATION: AutomationBehavior = {
  kind: 'attack',
  damage: 16,
  radius: 7,
  periodTicks: Math.round(PERIOD / 3),
  element: 'physical',
};

// ---------------------------------------------------------------------------
// Auras
// ---------------------------------------------------------------------------

/**
 * The Lighthouse pushes drop rates rather than speed, so stacking it with a
 * Power Plant is complementary instead of redundant — two auras that both
 * multiplied throughput would collapse into "build whichever is cheaper".
 */
const LIGHTHOUSE_AURA: AoEBuff = {
  radius: 9,
  mods: [
    { stat: 'automationYield', op: 'mul', value: 1.25 },
    { stat: 'enemyDropRate', op: 'mul', value: 1.15 },
    { stat: 'fishYield', op: 'mul', value: 1.2 },
  ],
  affects: ['mining_rod', 'fish_trap', 'offshore_drill', 'quarry', 'droid'],
  affectsPlayers: true,
};

const POWER_PLANT_AURA: AoEBuff = {
  radius: 6,
  mods: [{ stat: 'structureSpeed', op: 'mul', value: 1.5 }],
  affects: [
    'furnace', 'forge', 'windmill', 'sewing_station', 'inscription_table',
    'cauldron', 'sigil_maker', 'factory', 'spirit_forge',
    'mining_rod', 'fish_trap', 'offshore_drill', 'quarry', 'droid', 'ballista',
  ],
};

// ---------------------------------------------------------------------------
// The table
// ---------------------------------------------------------------------------

export const STRUCTURES: Record<StructureId, StructureDef> = {
  // --- production (the 9 crafting stations) --------------------------------
  furnace: {
    id: 'furnace',
    name: t('structure.furnace.name'),
    desc: t('structure.furnace.desc'),
    sprite: 'icon_smelting',
    category: 'production',
    recipe: 'build_furnace',
    unlockedBy: 'smelting',
    placement: ON_LAND,
    station: true,
    light: 2,
    bufferCap: BUFFER,
    refund: 0.5,
    nuclearUpgradeable: true,
  },
  forge: {
    id: 'forge',
    name: t('structure.forge.name'),
    desc: t('structure.forge.desc'),
    sprite: 'icon_craftsmanship',
    category: 'production',
    recipe: 'build_forge',
    unlockedBy: 'craftsmanship',
    placement: ON_LAND,
    station: true,
    light: 2,
    bufferCap: BUFFER,
    refund: 0.5,
    nuclearUpgradeable: true,
  },
  windmill: {
    id: 'windmill',
    name: t('structure.windmill.name'),
    desc: t('structure.windmill.desc'),
    sprite: 'icon_farming',
    category: 'production',
    recipe: 'build_windmill',
    unlockedBy: 'farming',
    placement: big(2, 2),
    station: true,
    bufferCap: BUFFER,
    refund: 0.5,
    nuclearUpgradeable: true,
  },
  sewing_station: {
    id: 'sewing_station',
    name: t('structure.sewing_station.name'),
    desc: t('structure.sewing_station.desc'),
    sprite: 'icon_sewing',
    category: 'production',
    recipe: 'build_sewing_station',
    unlockedBy: 'sewing',
    placement: ON_LAND,
    station: true,
    bufferCap: BUFFER,
    refund: 0.5,
    nuclearUpgradeable: true,
  },
  inscription_table: {
    id: 'inscription_table',
    name: t('structure.inscription_table.name'),
    desc: t('structure.inscription_table.desc'),
    sprite: 'icon_inscription',
    category: 'production',
    recipe: 'build_inscription_table',
    unlockedBy: 'inscription',
    placement: ON_LAND,
    station: true,
    bufferCap: BUFFER,
    refund: 0.5,
    nuclearUpgradeable: true,
  },
  cauldron: {
    id: 'cauldron',
    name: t('structure.cauldron.name'),
    desc: t('structure.cauldron.desc'),
    sprite: 'icon_alchemy',
    category: 'production',
    recipe: 'build_cauldron',
    unlockedBy: 'alchemy',
    placement: ON_LAND,
    station: true,
    light: 1,
    bufferCap: BUFFER,
    refund: 0.5,
    nuclearUpgradeable: true,
  },
  sigil_maker: {
    id: 'sigil_maker',
    name: t('structure.sigil_maker.name'),
    desc: t('structure.sigil_maker.desc'),
    sprite: 'icon_summoning',
    category: 'production',
    recipe: 'build_sigil_maker',
    unlockedBy: 'summoning',
    placement: ON_LAND,
    station: true,
    bufferCap: BUFFER,
    refund: 0.5,
    nuclearUpgradeable: true,
  },
  factory: {
    id: 'factory',
    name: t('structure.factory.name'),
    desc: t('structure.factory.desc'),
    sprite: 'icon_manufacturing',
    category: 'production',
    recipe: 'build_factory',
    unlockedBy: 'manufacturing',
    placement: big(2, 2),
    station: true,
    bufferCap: BUFFER * 2,
    refund: 0.5,
    nuclearUpgradeable: true,
  },
  spirit_forge: {
    id: 'spirit_forge',
    name: t('structure.spirit_forge.name'),
    desc: t('structure.spirit_forge.desc'),
    sprite: 'icon_thaumaturgy',
    category: 'production',
    recipe: 'build_spirit_forge',
    unlockedBy: 'thaumaturgy',
    placement: big(2, 2),
    station: true,
    light: 3,
    bufferCap: BUFFER,
    refund: 0.5,
    nuclearUpgradeable: true,
  },

  // --- automation (the genre core) -----------------------------------------
  mining_rod: {
    id: 'mining_rod',
    name: t('structure.mining_rod.name'),
    desc: t('structure.mining_rod.desc'),
    sprite: 'icon_mining',
    category: 'automation',
    recipe: 'build_mining_rod',
    unlockedBy: 'automation',
    placement: ON_LAND,
    automation: MINING_ROD_AUTOMATION,
    bufferCap: BUFFER,
    refund: 0.5,
    nuclearUpgradeable: true,
  },
  fish_trap: {
    id: 'fish_trap',
    name: t('structure.fish_trap.name'),
    desc: t('structure.fish_trap.desc'),
    sprite: 'icon_fishing',
    category: 'automation',
    recipe: 'build_fish_trap',
    unlockedBy: 'fishing',
    placement: {
      on: 'shore',
      adjacentTo: ['water'],
      requiresOwned: true,
      footprint: [1, 1],
      blocksMovement: false,
    },
    automation: FISH_TRAP_AUTOMATION,
    bufferCap: BUFFER,
    refund: 0.5,
    nuclearUpgradeable: true,
  },
  offshore_drill: {
    id: 'offshore_drill',
    name: t('structure.offshore_drill.name'),
    desc: t('structure.offshore_drill.desc'),
    sprite: 'icon_drilling',
    category: 'automation',
    recipe: 'build_offshore_drill',
    unlockedBy: 'drilling',
    placement: {
      on: 'shore',
      adjacentTo: ['water'],
      requiresOwned: true,
      footprint: [2, 2],
      blocksMovement: true,
    },
    automation: OFFSHORE_DRILL_AUTOMATION,
    bufferCap: BUFFER,
    refund: 0.5,
    nuclearUpgradeable: true,
  },
  quarry: {
    id: 'quarry',
    name: t('structure.quarry.name'),
    desc: t('structure.quarry.desc'),
    sprite: 'icon_geology',
    category: 'automation',
    recipe: 'build_quarry',
    unlockedBy: 'geology',
    placement: big(2, 2),
    automation: QUARRY_AUTOMATION,
    refund: 0.5,
    nuclearUpgradeable: true,
  },
  droid: {
    id: 'droid',
    name: t('structure.droid.name'),
    desc: t('structure.droid.desc'),
    sprite: 'icon_automation',
    category: 'automation',
    recipe: 'build_droid',
    unlockedBy: 'engineering',
    placement: ON_LAND_WALKABLE,
    automation: DROID_AUTOMATION,
    bufferCap: BUFFER,
    refund: 0.6,
    nuclearUpgradeable: true,
  },
  ballista: {
    id: 'ballista',
    name: t('structure.ballista.name'),
    desc: t('structure.ballista.desc'),
    sprite: 'icon_ballistics',
    category: 'automation',
    recipe: 'build_ballista',
    unlockedBy: 'ballistics',
    placement: ON_LAND,
    automation: BALLISTA_AUTOMATION,
    refund: 0.5,
    nuclearUpgradeable: true,
  },

  // --- economy --------------------------------------------------------------
  market: {
    id: 'market',
    name: t('structure.market.name'),
    desc: t('structure.market.desc'),
    sprite: 'icon_trade',
    category: 'economy',
    recipe: 'build_market',
    unlockedBy: 'trade',
    placement: big(2, 2),
    refund: 0.5,
    nuclearUpgradeable: false,
  },
  bank: {
    id: 'bank',
    name: t('structure.bank.name'),
    desc: t('structure.bank.desc'),
    sprite: 'icon_banking',
    category: 'economy',
    recipe: 'build_bank',
    unlockedBy: 'banking',
    placement: ON_LAND,
    // Coins accrue on the same declarative path as ore and fish, so interest,
    // the Treasury adjacency bonus and offline catch-up share one code path.
    automation: { kind: 'coins', perPeriod: 25, periodTicks: BALANCE.economy.bankPeriodTicks },
    refund: 0.75,
    nuclearUpgradeable: false,
  },
  slot_machine: {
    id: 'slot_machine',
    name: t('structure.slot_machine.name'),
    desc: t('structure.slot_machine.desc'),
    sprite: 'icon_gambling',
    category: 'economy',
    recipe: 'build_slot_machine',
    unlockedBy: 'gambling',
    placement: ON_LAND,
    light: 1,
    refund: 0.5,
    nuclearUpgradeable: false,
  },
  vault: {
    id: 'vault',
    name: t('structure.vault.name'),
    desc: t('structure.vault.desc'),
    sprite: 'icon_treasury',
    category: 'economy',
    recipe: 'build_vault',
    unlockedBy: 'treasury',
    placement: { ...ON_LAND, maxCount: 4 },
    refund: 0.75,
    nuclearUpgradeable: false,
  },

  // --- utility --------------------------------------------------------------
  lighthouse: {
    id: 'lighthouse',
    name: t('structure.lighthouse.name'),
    desc: t('structure.lighthouse.desc'),
    sprite: 'icon_optics',
    category: 'utility',
    recipe: 'build_lighthouse',
    unlockedBy: 'optics',
    placement: { ...big(2, 3), maxCount: 8 },
    aura: LIGHTHOUSE_AURA,
    light: 12,
    refund: 0.5,
    nuclearUpgradeable: false,
  },
  power_plant: {
    id: 'power_plant',
    name: t('structure.power_plant.name'),
    desc: t('structure.power_plant.desc'),
    sprite: 'icon_physics',
    category: 'utility',
    recipe: 'build_power_plant',
    unlockedBy: 'physics',
    placement: big(2, 2),
    aura: POWER_PLANT_AURA,
    light: 3,
    refund: 0.5,
    nuclearUpgradeable: false,
  },
  brazier: {
    id: 'brazier',
    name: t('structure.brazier.name'),
    desc: t('structure.brazier.desc'),
    sprite: 'icon_cooking',
    category: 'utility',
    recipe: 'build_brazier',
    placement: ON_LAND,
    light: 7,
    refund: 0.75,
    nuclearUpgradeable: false,
  },
  torch: {
    id: 'torch',
    name: t('structure.torch.name'),
    desc: t('structure.torch.desc'),
    sprite: 'icon_lasers',
    category: 'utility',
    recipe: 'build_torch',
    placement: ON_LAND_WALKABLE,
    light: 5,
    // Torches are placed and pulled up constantly while exploring at night;
    // anything less than a full refund would tax the player for lighting.
    refund: 1,
    nuclearUpgradeable: false,
  },
  sprinkler: {
    id: 'sprinkler',
    name: t('structure.sprinkler.name'),
    desc: t('structure.sprinkler.desc'),
    sprite: 'icon_agriculture',
    category: 'utility',
    recipe: 'build_sprinkler',
    unlockedBy: 'agriculture',
    placement: ON_LAND_WALKABLE,
    automation: { kind: 'water', radius: 3, periodTicks: PERIOD * 5 },
    refund: 0.75,
    nuclearUpgradeable: false,
  },
  spike_trap: {
    id: 'spike_trap',
    name: t('structure.spike_trap.name'),
    desc: t('structure.spike_trap.desc'),
    sprite: 'icon_combat',
    category: 'utility',
    recipe: 'build_spike_trap',
    unlockedBy: 'combat',
    placement: ON_LAND_WALKABLE,
    automation: { kind: 'attack', damage: 9, radius: 1, periodTicks: PERIOD, element: 'physical' },
    refund: 0.75,
    nuclearUpgradeable: false,
  },
  fence: {
    id: 'fence',
    name: t('structure.fence.name'),
    desc: t('structure.fence.desc'),
    sprite: 'icon_masonry',
    category: 'utility',
    recipe: 'build_fence',
    unlockedBy: 'masonry',
    placement: ON_LAND,
    refund: 1,
    nuclearUpgradeable: false,
  },
  bridge: {
    id: 'bridge',
    name: t('structure.bridge.name'),
    desc: t('structure.bridge.desc'),
    sprite: 'icon_architecture',
    category: 'utility',
    recipe: 'build_bridge',
    unlockedBy: 'architecture',
    placement: {
      on: 'water',
      requiresOwned: true,
      footprint: [1, 1],
      blocksMovement: false,
    },
    refund: 1,
    nuclearUpgradeable: false,
  },
  landfill: {
    id: 'landfill',
    name: t('structure.landfill.name'),
    desc: t('structure.landfill.desc'),
    sprite: 'icon_colonization',
    category: 'utility',
    recipe: 'build_landfill',
    unlockedBy: 'colonization',
    placement: {
      on: 'water',
      requiresOwned: true,
      footprint: [1, 1],
      blocksMovement: false,
    },
    // Landfill permanently converts water to land; a full refund keeps a
    // misplaced tile from being a permanent scar on the parcel.
    refund: 1,
    nuclearUpgradeable: false,
  },
  flag: {
    id: 'flag',
    name: t('structure.flag.name'),
    desc: t('structure.flag.desc'),
    sprite: 'icon_logistics',
    category: 'utility',
    recipe: 'build_flag',
    placement: ON_LAND_WALKABLE,
    refund: 1,
    nuclearUpgradeable: false,
  },

  // --- special --------------------------------------------------------------
  shrine: {
    id: 'shrine',
    name: t('structure.shrine.name'),
    desc: t('structure.shrine.desc'),
    sprite: 'icon_faith',
    category: 'special',
    // Worldgen places most shrines, but the recipe exists so a player can add
    // one to a parcel that lacks it.
    recipe: 'build_shrine',
    unlockedBy: 'faith',
    placement: {
      on: 'land',
      requiresOwned: false,
      footprint: [1, 2],
      blocksMovement: true,
    },
    light: 3,
    // A shrine found by worldgen still refunds if the player wants the tile
    // back. "You may not remove this" is exactly the rule we are here to drop.
    refund: 0.5,
    nuclearUpgradeable: false,
  },
  portal: {
    id: 'portal',
    name: t('structure.portal.name'),
    desc: t('structure.portal.desc'),
    sprite: 'icon_magic',
    category: 'special',
    recipe: 'build_portal',
    unlockedBy: 'thaumaturgy',
    placement: {
      on: 'any',
      requiresOwned: false,
      footprint: [2, 2],
      blocksMovement: false,
      maxCount: 2,
    },
    light: 4,
    refund: 0.5,
    nuclearUpgradeable: false,
  },
  museum: {
    id: 'museum',
    name: t('structure.museum.name'),
    desc: t('structure.museum.desc'),
    sprite: 'icon_artistry',
    category: 'special',
    recipe: 'build_museum',
    unlockedBy: 'artistry',
    placement: { ...big(3, 2), maxCount: 1 },
    // Donations survive demolition — the museum is a record, not a container.
    refund: 0.5,
    nuclearUpgradeable: false,
  },
  storage_chest: {
    id: 'storage_chest',
    name: t('structure.storage_chest.name'),
    desc: t('structure.storage_chest.desc'),
    sprite: 'icon_storage',
    category: 'special',
    recipe: 'build_storage_chest',
    unlockedBy: 'storage',
    placement: ON_LAND,
    refund: 0.75,
    nuclearUpgradeable: false,
  },
  bed: {
    id: 'bed',
    name: t('structure.bed.name'),
    desc: t('structure.bed.desc'),
    sprite: 'icon_voracity',
    category: 'special',
    recipe: 'build_bed',
    placement: big(1, 2),
    refund: 0.75,
    nuclearUpgradeable: false,
  },
  plot: {
    id: 'plot',
    name: t('structure.plot.name'),
    desc: t('structure.plot.desc'),
    sprite: 'tile_dig_spot',
    category: 'special',
    recipe: 'build_plot',
    unlockedBy: 'farming',
    placement: ON_LAND_WALKABLE,
    refund: 1,
    nuclearUpgradeable: false,
  },
};

/**
 * Recipe id a structure is built by, or null for worldgen-only structures.
 *
 * The convention is mechanical (`build_<id>`) so `recipes.ts` and this file can
 * be authored independently and still agree.
 */
export function buildRecipeId(id: StructureId): string | null {
  return STRUCTURES[id].recipe ?? null;
}
