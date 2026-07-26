/**
 * Tools and weapons.
 *
 * THE ONE RULE: `perks` lists only what a tier INTRODUCES. `cumulativePerks()`
 * in `systems/effects/aggregate.ts` walks the chain from tier 0 and unions
 * everything at or below the equipped tier, so repeating a lower tier's perk
 * here would double-apply it. Every chain therefore tells a story that only ever
 * grows: the Golden Sword's coin-drop survives onto every sword above it, and an
 * upgrade can never be a downgrade. `tools.test.ts` asserts both halves — strict
 * superset, and no repeated perk id.
 *
 * `power` gates which node tier is harvestable at all and is strictly increasing
 * within every chain, so "the next pickaxe opens the next rock" needs no table.
 *
 * Recipe ids follow `craft_<item id>` by convention. The recipes themselves live
 * in `recipes.ts`; naming them here rather than importing keeps the two tables
 * independently authorable.
 */

import type {
  AxeId,
  BowId,
  ElementalRodId,
  FishingRodId,
  PickaxeId,
  ShovelId,
  SkillId,
  SwordId,
  ToolId,
  WeaponId,
} from './ids';
import {
  AXE_CHAIN,
  BOW_CHAIN,
  ELEMENTAL_ROD_IDS,
  FISHING_ROD_CHAIN,
  PICKAXE_CHAIN,
  SHOVEL_CHAIN,
  SWORD_CHAIN,
} from './ids';
import type { Modifier } from './schema/effects';
import type { ToolDef, ToolPerk, WeaponBehavior, WeaponDef } from './schema/progression';
import { t } from '../core/types';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const add = (stat: Modifier['stat'], value: number): Modifier => ({ stat, op: 'add', value });

function perk(id: string, mods: readonly Modifier[]): ToolPerk {
  return { id, mods, name: t(`perk.${id}.name`), desc: t(`perk.${id}.desc`) };
}

interface Stats {
  readonly power: number;
  readonly damage: number;
  readonly energy: number;
  readonly value: number;
}

/** Position in a chain, resolved from the chain array so `tier` cannot drift. */
function tierOf(chain: readonly string[], id: string): number {
  const i = chain.indexOf(id);
  if (i < 0) throw new Error(`${id} is not in its chain`);
  return i;
}

// ---------------------------------------------------------------------------
// Pickaxes — the spine of the game. 10 tiers, power 1..10.
// ---------------------------------------------------------------------------

const PICKAXE_STATS: Record<PickaxeId, Stats> = {
  pickaxe_basic: { power: 1, damage: 2, energy: 3, value: 20 },
  pickaxe_slimy: { power: 2, damage: 3, energy: 3, value: 90 },
  pickaxe_bone: { power: 3, damage: 4, energy: 3, value: 260 },
  pickaxe_fiery: { power: 4, damage: 6, energy: 3, value: 700 },
  pickaxe_crystal: { power: 5, damage: 8, energy: 3, value: 1_800 },
  pickaxe_demon: { power: 6, damage: 11, energy: 3, value: 4_200 },
  pickaxe_nuclear: { power: 7, damage: 14, energy: 3, value: 9_500 },
  pickaxe_void: { power: 8, damage: 18, energy: 2, value: 21_000 },
  pickaxe_cosmic: { power: 9, damage: 23, energy: 2, value: 48_000 },
  pickaxe_obliterator: { power: 10, damage: 30, energy: 2, value: 120_000 },
};

/** Introduced at each tier only. Read down the column to see the story. */
const PICKAXE_PERKS: Record<PickaxeId, readonly ToolPerk[]> = {
  pickaxe_basic: [perk('pickaxe_bite', [add('toolPower', 1)])],
  pickaxe_slimy: [perk('pickaxe_slime_split', [add('stoneYield', 0.1)])],
  pickaxe_bone: [perk('pickaxe_bone_swing', [add('gatherSpeed', 0.1)])],
  pickaxe_fiery: [perk('pickaxe_fiery_seam', [add('coalChance', 0.05)])],
  pickaxe_crystal: [perk('pickaxe_crystal_facet', [add('gemChance', 0.05)])],
  pickaxe_demon: [perk('pickaxe_demon_veins', [add('oreYield', 0.2)])],
  pickaxe_nuclear: [perk('pickaxe_nuclear_core', [add('toolPower', 2), add('oreYield', 0.15)])],
  /** The void tier is where mining stops costing a stamina bar to think about. */
  pickaxe_void: [perk('pickaxe_void_thrift', [add('gatherEnergyCost', -0.2)])],
  pickaxe_cosmic: [perk('pickaxe_cosmic_prism', [add('gemChance', 0.1)])],
  pickaxe_obliterator: [perk('pickaxe_obliterate', [add('toolPower', 3), add('gatherYield', 0.25)])],
};

const PICKAXE_SKILL: Partial<Record<PickaxeId, SkillId>> = {
  pickaxe_bone: 'mining',
  pickaxe_fiery: 'smelting',
  pickaxe_crystal: 'prospecting',
  pickaxe_demon: 'geology',
  pickaxe_nuclear: 'nuclear',
  pickaxe_void: 'calciverous',
  pickaxe_cosmic: 'manufacturing',
  pickaxe_obliterator: 'lasers',
};

// ---------------------------------------------------------------------------
// Axes, shovels, rods — short chains, one clear job each
// ---------------------------------------------------------------------------

const AXE_STATS: Record<AxeId, Stats> = {
  axe_basic: { power: 1, damage: 3, energy: 3, value: 20 },
  axe_iron: { power: 3, damage: 5, energy: 3, value: 220 },
  axe_steel: { power: 5, damage: 8, energy: 3, value: 1_400 },
  axe_mithril: { power: 7, damage: 12, energy: 2, value: 8_000 },
};

const AXE_PERKS: Record<AxeId, readonly ToolPerk[]> = {
  axe_basic: [perk('axe_bite', [add('woodYield', 0.05)])],
  axe_iron: [
    perk('axe_iron_felling', [
      { stat: 'gatherSpeed', op: 'add', value: 0.15, scope: { node: ['tree', 'pine_tree', 'dead_tree', 'palm_tree'] } },
    ]),
  ],
  axe_steel: [perk('axe_steel_grain', [add('woodYield', 0.25)])],
  axe_mithril: [perk('axe_mithril_edge', [add('toolPower', 2), add('gatherEnergyCost', -0.15)])],
};

const SHOVEL_STATS: Record<ShovelId, Stats> = {
  shovel_basic: { power: 1, damage: 1, energy: 3, value: 20 },
  shovel_iron: { power: 3, damage: 2, energy: 3, value: 240 },
  shovel_steel: { power: 5, damage: 4, energy: 2, value: 1_600 },
};

const SHOVEL_PERKS: Record<ShovelId, readonly ToolPerk[]> = {
  shovel_basic: [perk('shovel_scoop', [add('digYield', 0.05)])],
  shovel_iron: [perk('shovel_iron_sift', [add('archaeologyChance', 0.02)])],
  shovel_steel: [perk('shovel_steel_trench', [add('digYield', 0.3), add('toolPower', 2)])],
};

const FISHING_ROD_STATS: Record<FishingRodId, Stats> = {
  fishing_rod_basic: { power: 1, damage: 1, energy: 2, value: 30 },
  fishing_rod_steel: { power: 3, damage: 2, energy: 2, value: 900 },
};

const FISHING_ROD_PERKS: Record<FishingRodId, readonly ToolPerk[]> = {
  fishing_rod_basic: [perk('rod_cast', [add('fishSpeed', 0.05)])],
  fishing_rod_steel: [perk('rod_steel_haul', [add('fishYield', 0.3), add('fishSpeed', 0.25)])],
};

// ---------------------------------------------------------------------------
// Swords — melee. The Golden tier is the canonical inherited perk.
// ---------------------------------------------------------------------------

const SWORD_STATS: Record<SwordId, Stats> = {
  sword_basic: { power: 1, damage: 5, energy: 2, value: 30 },
  sword_bone: { power: 2, damage: 9, energy: 2, value: 280 },
  sword_golden: { power: 3, damage: 14, energy: 2, value: 900 },
  sword_druid: { power: 4, damage: 20, energy: 2, value: 2_400 },
  sword_crystal: { power: 5, damage: 28, energy: 2, value: 5_600 },
  sword_demon: { power: 6, damage: 38, energy: 2, value: 12_000 },
  sword_nuclear: { power: 7, damage: 50, energy: 2, value: 26_000 },
  sword_void: { power: 8, damage: 66, energy: 2, value: 58_000 },
  sword_cosmic: { power: 9, damage: 88, energy: 2, value: 140_000 },
};

const SWORD_PERKS: Record<SwordId, readonly ToolPerk[]> = {
  sword_basic: [perk('sword_swing', [add('attackSpeed', 0.05)])],
  sword_bone: [perk('sword_bone_harvest', [add('enemyDropRate', 0.15)])],
  /**
   * The perk the whole inheritance design exists for. A player who upgrades past
   * the Golden Sword keeps its coin drop forever; losing it would read as a bug.
   */
  sword_golden: [perk('sword_golden_greed', [add('enemyCoinDrop', 0.35)])],
  sword_druid: [perk('sword_druid_sap', [add('lifesteal', 0.03)])],
  sword_crystal: [perk('sword_crystal_edge', [add('critChance', 0.08)])],
  sword_demon: [perk('sword_demon_cruelty', [add('critDamage', 0.3)])],
  sword_nuclear: [perk('sword_nuclear_shock', [add('knockback', 0.5), add('attackRange', 4)])],
  sword_void: [perk('sword_void_drain', [add('lifesteal', 0.07)])],
  sword_cosmic: [perk('sword_cosmic_mastery', [add('attackSpeed', 0.25), add('critChance', 0.1)])],
};

/** Melee arc widens with the blade, so late swords sweep crowds. */
const SWORD_ARC: Record<SwordId, number> = {
  sword_basic: 70,
  sword_bone: 75,
  sword_golden: 80,
  sword_druid: 85,
  sword_crystal: 95,
  sword_demon: 105,
  sword_nuclear: 115,
  sword_void: 130,
  sword_cosmic: 150,
};

// ---------------------------------------------------------------------------
// Bows — projectile. Lower damage than swords, paid back in range and volleys.
// ---------------------------------------------------------------------------

const BOW_STATS: Record<BowId, Stats> = {
  bow_basic: { power: 1, damage: 4, energy: 2, value: 40 },
  bow_bone: { power: 2, damage: 7, energy: 2, value: 320 },
  bow_skull: { power: 3, damage: 11, energy: 2, value: 1_000 },
  bow_crystal: { power: 4, damage: 17, energy: 2, value: 3_000 },
  bow_demon: { power: 5, damage: 25, energy: 2, value: 8_000 },
  bow_nuclear: { power: 6, damage: 35, energy: 2, value: 20_000 },
  bow_void: { power: 7, damage: 48, energy: 2, value: 46_000 },
  bow_cosmic: { power: 8, damage: 64, energy: 2, value: 110_000 },
};

const BOW_PERKS: Record<BowId, readonly ToolPerk[]> = {
  bow_basic: [perk('bow_reach', [add('attackRange', 32)])],
  bow_bone: [perk('bow_bone_fletch', [add('projectileSpeed', 0.15)])],
  bow_skull: [perk('bow_skull_scavenge', [add('enemyDropRate', 0.2)])],
  bow_crystal: [perk('bow_crystal_aim', [add('critChance', 0.1)])],
  /** The multishot tier. Everything above it keeps the extra arrow. */
  bow_demon: [perk('bow_demon_split', [add('projectileCount', 1)])],
  bow_nuclear: [perk('bow_nuclear_payload', [add('attackDamage', 6)])],
  bow_void: [perk('bow_void_flight', [add('projectileSpeed', 0.35)])],
  bow_cosmic: [perk('bow_cosmic_volley', [add('projectileCount', 2), add('critDamage', 0.4)])],
};

const BOW_PROJECTILE_SPEED: Record<BowId, number> = {
  bow_basic: 200,
  bow_bone: 220,
  bow_skull: 240,
  bow_crystal: 260,
  bow_demon: 280,
  bow_nuclear: 300,
  bow_void: 330,
  bow_cosmic: 370,
};

// ---------------------------------------------------------------------------
// Elemental rods — dungeon rewards, one per dungeon. No recipe by design.
// ---------------------------------------------------------------------------

/**
 * Rods deliberately carry NO perks.
 *
 * `cumulativePerks()` resolves perks by walking the chain array, and a rod is
 * not a member of any chain, so a perk written here would be silently
 * unreachable — worse than absent. A rod's identity is its `behavior.element`
 * and its raw damage instead. They declare `chain: 'bow'` at tier 0 so they
 * inherit the basic ranged-reach perk, which is the one thing they should share
 * with the ranged family.
 */
const ROD_SPEC: Record<
  ElementalRodId,
  { readonly stats: Stats; readonly behavior: WeaponBehavior; readonly source: SkillId | undefined }
> = {
  rod_thunder: {
    stats: { power: 6, damage: 42, energy: 3, value: 30_000 },
    behavior: { kind: 'area', range: 96, element: 'thunder' },
    source: undefined,
  },
  rod_fire: {
    stats: { power: 6, damage: 46, energy: 3, value: 34_000 },
    behavior: { kind: 'projectile', range: 140, projectileSpeed: 240, pierce: 1, element: 'fire' },
    source: undefined,
  },
  rod_necro: {
    stats: { power: 7, damage: 52, energy: 3, value: 40_000 },
    behavior: { kind: 'projectile', range: 120, projectileSpeed: 190, pierce: 3, element: 'necro' },
    source: undefined,
  },
  rod_ice: {
    stats: { power: 7, damage: 44, energy: 3, value: 40_000 },
    behavior: { kind: 'area', range: 88, element: 'ice' },
    source: undefined,
  },
  /** The Death rod deals void damage: the only weapon that scales into the Void. */
  rod_death: {
    stats: { power: 8, damage: 70, energy: 4, value: 90_000 },
    behavior: { kind: 'beam', range: 176, pierce: 6, element: 'void' },
    source: undefined,
  },
};

// ---------------------------------------------------------------------------
// Assembly
// ---------------------------------------------------------------------------

type AnyGear = ToolDef | WeaponDef;

function toolEntry(
  id: ToolId,
  chain: ToolDef['chain'],
  chainArr: readonly string[],
  slot: ToolDef['slot'],
  stats: Stats,
  perks: readonly ToolPerk[],
  unlockedBy: SkillId | undefined,
): ToolDef {
  return {
    id,
    sprite: `tool_${id}`,
    slot,
    chain,
    tier: tierOf(chainArr, id),
    power: stats.power,
    damage: stats.damage,
    energy: stats.energy,
    value: stats.value,
    perks,
    recipe: `craft_${id}`,
    unlockedBy,
    name: t(`item.${id}.name`),
    desc: t(`item.${id}.desc`),
  };
}

function weaponEntry(
  id: WeaponId,
  chain: ToolDef['chain'],
  tier: number,
  stats: Stats,
  perks: readonly ToolPerk[],
  behavior: WeaponBehavior,
  recipe: string | undefined,
): WeaponDef {
  return {
    id,
    sprite: `wpn_${id}`,
    slot: 'weapon',
    chain,
    tier,
    power: stats.power,
    damage: stats.damage,
    energy: stats.energy,
    value: stats.value,
    perks,
    recipe,
    behavior,
    name: t(`item.${id}.name`),
    desc: t(`item.${id}.desc`),
  };
}

function buildGear(): Record<ToolId | WeaponId, AnyGear> {
  const out = {} as Record<ToolId | WeaponId, AnyGear>;

  for (const id of PICKAXE_CHAIN) {
    out[id] = toolEntry(id, 'pickaxe', PICKAXE_CHAIN, 'pickaxe', PICKAXE_STATS[id], PICKAXE_PERKS[id], PICKAXE_SKILL[id]);
  }
  for (const id of AXE_CHAIN) {
    out[id] = toolEntry(id, 'axe', AXE_CHAIN, 'axe', AXE_STATS[id], AXE_PERKS[id], id === 'axe_basic' ? undefined : 'woodcutting');
  }
  for (const id of SHOVEL_CHAIN) {
    out[id] = toolEntry(id, 'shovel', SHOVEL_CHAIN, 'shovel', SHOVEL_STATS[id], SHOVEL_PERKS[id], id === 'shovel_basic' ? undefined : 'deposit');
  }
  for (const id of FISHING_ROD_CHAIN) {
    out[id] = toolEntry(
      id,
      'fishing_rod',
      FISHING_ROD_CHAIN,
      'fishing_rod',
      FISHING_ROD_STATS[id],
      FISHING_ROD_PERKS[id],
      'fishing',
    );
  }
  for (const id of SWORD_CHAIN) {
    out[id] = weaponEntry(
      id,
      'sword',
      tierOf(SWORD_CHAIN, id),
      SWORD_STATS[id],
      SWORD_PERKS[id],
      { kind: 'melee', arc: SWORD_ARC[id], range: 26 + tierOf(SWORD_CHAIN, id) * 2, element: 'physical' },
      `craft_${id}`,
    );
  }
  for (const id of BOW_CHAIN) {
    out[id] = weaponEntry(
      id,
      'bow',
      tierOf(BOW_CHAIN, id),
      BOW_STATS[id],
      BOW_PERKS[id],
      {
        kind: 'projectile',
        range: 120 + tierOf(BOW_CHAIN, id) * 10,
        projectileSpeed: BOW_PROJECTILE_SPEED[id],
        pierce: tierOf(BOW_CHAIN, id) >= 5 ? 1 : 0,
        element: 'physical',
      },
      `craft_${id}`,
    );
  }
  for (const id of ELEMENTAL_ROD_IDS) {
    const spec = ROD_SPEC[id];
    // No `recipe`: rods are dungeon completion rewards, and a craftable reward
    // is not a reward.
    out[id] = weaponEntry(id, 'bow', 0, spec.stats, [], spec.behavior, undefined);
  }

  return out;
}

/** Total over every tool and weapon id. */
export const TOOLS: Record<ToolId | WeaponId, AnyGear> = buildGear();

export function toolDef(id: ToolId | WeaponId): AnyGear {
  return TOOLS[id];
}

/** Narrowing helper for call sites that need the weapon-only fields. */
export function isWeaponDef(def: AnyGear): def is WeaponDef {
  return 'behavior' in def;
}
