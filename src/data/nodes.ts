/**
 * The 24 harvestable world nodes.
 *
 * Three structural decisions worth stating:
 *
 *   1. **Gems are a `oneOf` group.** A rock rolls its gem entries as a single
 *      weighted pick, so one rock can never yield two gems. Expressing that as
 *      data rather than as a branch in the harvest system means the gem economy
 *      can be retuned by editing numbers, and the "at most one" guarantee is
 *      testable without running the simulation.
 *   2. **Coal is a skill-gated drop.** `when: [{ c: 'hasSkill', skill: 'geology' }]`
 *      on the ore rocks. A skill that unlocks a drop needs no code: the same
 *      condition evaluator that gates modifiers and quests gates this too.
 *   3. **Tool tier tracks biome distance.** No node above tier 1 spawns in
 *      `grass`, because the starting land must be fully harvestable with the
 *      hand-crafted starter tools. Tier 4-5 nodes live in `fire` and `void`,
 *      which are reached only after the corresponding gear exists.
 *
 * `dig_spot` and `fishing_spot` carry ordinary weighted archaeology drops here.
 * The pity floor that guarantees an eventual find lives in the archaeology
 * system, not in this table — a drop table that knew about pity would no longer
 * be data.
 */

import type { BiomeId, NodeId } from './ids/world';
import type { DropEntry, ResourceNodeDef } from './schema/items';
import type { GemId } from './ids/resources';
import { BALANCE } from './balance';
import { t } from '../core/types';

type NodeSpec = Omit<ResourceNodeDef, 'id' | 'name' | 'desc'>;

/** Base respawn. Multiplied per node so rarer nodes stay rare. */
const R = BALANCE.world.nodeRespawnTicks;

const ALL_BIOMES: readonly BiomeId[] = ['grass', 'desert', 'winter', 'graveyard', 'fire', 'void'];

const GEM_ORDER: readonly GemId[] = ['ruby', 'emerald', 'topaz', 'amethyst'];

/**
 * A mutually-exclusive gem group. Chances are per-gem and biome-scaled by the
 * caller; their sum is the probability the rock yields any gem at all, and a
 * test asserts it stays under 1.
 */
function gems(group: string, chances: readonly [number, number, number, number]): readonly DropEntry[] {
  return GEM_ORDER.map((item, i) => ({
    item,
    min: 1,
    max: 1,
    chance: chances[i] ?? 0,
    oneOf: group,
  }));
}

/** Coal only falls out of ore rock for a player who took Geology. */
function geologyCoal(min: number, max: number, chance: number): DropEntry {
  return { item: 'coal', min, max, chance, when: [{ c: 'hasSkill', skill: 'geology' }] };
}

// ---------------------------------------------------------------------------
// The table
// ---------------------------------------------------------------------------

const NODE_SPECS: Record<NodeId, NodeSpec> = {
  // --- Trees (axe) ---------------------------------------------------------
  tree: {
    sprite: 'tile_tree', tier: 0, tool: 'axe', hp: 4, energy: 3,
    drops: [
      { item: 'wood', min: 2, max: 4, chance: 1 },
      { item: 'fiber', min: 1, max: 1, chance: 0.3 },
    ],
    respawnTicks: R, size: [1, 2], biomes: ['grass'], weight: 30, xp: 3,
  },
  pine_tree: {
    sprite: 'tile_pine_tree', tier: 1, tool: 'axe', hp: 5, energy: 3,
    drops: [
      { item: 'wood', min: 3, max: 5, chance: 1 },
      { item: 'fiber', min: 1, max: 2, chance: 0.25 },
    ],
    respawnTicks: R, size: [1, 2], biomes: ['winter'], weight: 28, xp: 4,
  },
  dead_tree: {
    sprite: 'tile_dead_tree', tier: 2, tool: 'axe', hp: 5, energy: 4,
    drops: [
      { item: 'wood', min: 2, max: 4, chance: 1 },
      { item: 'bone', min: 1, max: 1, chance: 0.2 },
      { item: 'coal', min: 1, max: 1, chance: 0.15 },
    ],
    respawnTicks: R, size: [1, 2], biomes: ['graveyard', 'fire'], weight: 22, xp: 6,
  },
  palm_tree: {
    sprite: 'tile_palm_tree', tier: 1, tool: 'axe', hp: 4, energy: 3,
    drops: [
      { item: 'wood', min: 3, max: 4, chance: 1 },
      { item: 'cactus_fruit', min: 1, max: 2, chance: 0.35 },
    ],
    respawnTicks: R, size: [1, 2], biomes: ['desert'], weight: 26, xp: 4,
  },

  // --- Rocks (pickaxe) -----------------------------------------------------
  // Gem odds climb with rock tier: the tier-0 rock is a 2.4% gem source, the
  // void rock is 13%. That spread is what makes prospecting deeper biomes the
  // efficient way to farm gems rather than grinding the starting land.
  rock: {
    sprite: 'tile_rock', tier: 0, tool: 'pickaxe', hp: 5, energy: 4,
    drops: [
      { item: 'stone', min: 2, max: 4, chance: 1 },
      { item: 'clay', min: 1, max: 1, chance: 0.25 },
      { item: 'sand', min: 1, max: 1, chance: 0.2 },
      geologyCoal(1, 2, 0.25),
      ...gems('rock_gem', [0.006, 0.006, 0.006, 0.006]),
    ],
    respawnTicks: R, size: [1, 1], biomes: ['grass', 'desert', 'winter', 'graveyard'], weight: 26, xp: 3,
  },
  coal_rock: {
    sprite: 'tile_coal_rock', tier: 1, tool: 'pickaxe', hp: 6, energy: 4,
    drops: [
      { item: 'coal', min: 2, max: 4, chance: 1 },
      { item: 'stone', min: 1, max: 2, chance: 0.5 },
      ...gems('coal_rock_gem', [0.008, 0.008, 0.008, 0.008]),
    ],
    respawnTicks: Math.round(R * 1.2), size: [1, 1], biomes: ['grass', 'desert', 'winter', 'fire'], weight: 14, xp: 5,
  },
  iron_rock: {
    sprite: 'tile_iron_rock', tier: 1, tool: 'pickaxe', hp: 7, energy: 5,
    drops: [
      { item: 'iron_ore', min: 1, max: 3, chance: 1 },
      { item: 'copper_ore', min: 1, max: 2, chance: 0.5 },
      { item: 'stone', min: 1, max: 2, chance: 0.6 },
      geologyCoal(1, 2, 0.3),
      ...gems('iron_rock_gem', [0.01, 0.01, 0.01, 0.01]),
    ],
    respawnTicks: Math.round(R * 1.3), size: [1, 1], biomes: ['grass', 'desert', 'winter', 'graveyard'], weight: 16, xp: 6,
  },
  gold_rock: {
    sprite: 'tile_gold_rock', tier: 2, tool: 'pickaxe', hp: 9, energy: 6,
    drops: [
      { item: 'gold_ore', min: 1, max: 2, chance: 1 },
      { item: 'silver_ore', min: 1, max: 2, chance: 0.6 },
      { item: 'stone', min: 1, max: 2, chance: 0.5 },
      geologyCoal(1, 2, 0.3),
      ...gems('gold_rock_gem', [0.015, 0.015, 0.015, 0.015]),
    ],
    respawnTicks: Math.round(R * 1.6), size: [1, 1], biomes: ['desert', 'winter', 'graveyard'], weight: 10, xp: 10,
  },
  crystal_rock: {
    sprite: 'tile_crystal_rock', tier: 3, tool: 'pickaxe', hp: 11, energy: 7,
    drops: [
      { item: 'crystal', min: 1, max: 3, chance: 1 },
      { item: 'silver_ore', min: 1, max: 2, chance: 0.4 },
      geologyCoal(1, 2, 0.25),
      ...gems('crystal_rock_gem', [0.02, 0.02, 0.02, 0.02]),
    ],
    respawnTicks: Math.round(R * 1.8), size: [1, 1], biomes: ['winter', 'graveyard'], weight: 8, xp: 14,
  },
  mithril_rock: {
    sprite: 'tile_mithril_rock', tier: 4, tool: 'pickaxe', hp: 14, energy: 8,
    drops: [
      { item: 'mithril_ore', min: 1, max: 2, chance: 1 },
      { item: 'gold_ore', min: 1, max: 2, chance: 0.5 },
      geologyCoal(1, 3, 0.3),
      ...gems('mithril_rock_gem', [0.02, 0.02, 0.025, 0.025]),
    ],
    respawnTicks: Math.round(R * 2.2), size: [1, 1], biomes: ['graveyard', 'fire'], weight: 6, xp: 20,
  },
  obsidian_rock: {
    sprite: 'tile_obsidian_rock', tier: 4, tool: 'pickaxe', hp: 15, energy: 8,
    drops: [
      { item: 'stone', min: 2, max: 5, chance: 1 },
      { item: 'coal', min: 1, max: 3, chance: 0.7 },
      { item: 'cinderbloom', min: 1, max: 1, chance: 0.1 },
      { item: 'onyx_relic', min: 1, max: 1, chance: 0.05 },
      ...gems('obsidian_rock_gem', [0.05, 0.01, 0.02, 0.02]),
    ],
    respawnTicks: Math.round(R * 2), size: [1, 1], biomes: ['fire'], weight: 12, xp: 18,
  },
  void_rock: {
    sprite: 'tile_void_rock', tier: 5, tool: 'pickaxe', hp: 18, energy: 9,
    drops: [
      { item: 'voidstone', min: 1, max: 3, chance: 1 },
      { item: 'void_shard', min: 1, max: 2, chance: 0.4 },
      { item: 'onyx_relic', min: 1, max: 1, chance: 0.06 },
      ...gems('void_rock_gem', [0.02, 0.02, 0.03, 0.06]),
    ],
    respawnTicks: Math.round(R * 2.5), size: [1, 1], biomes: ['void'], weight: 14, xp: 28,
  },
  uranium_vein: {
    sprite: 'tile_uranium_vein', tier: 4, tool: 'pickaxe', hp: 16, energy: 9,
    drops: [
      { item: 'uranium', min: 1, max: 2, chance: 1 },
      { item: 'stone', min: 1, max: 3, chance: 0.5 },
      { item: 'coal', min: 1, max: 2, chance: 0.4 },
    ],
    respawnTicks: Math.round(R * 2.4), size: [1, 1], biomes: ['fire', 'void'], weight: 5, xp: 22,
  },

  // --- Foraged plants (hands) ----------------------------------------------
  // Wild crops drop from wild plants at low rates. That is the only source of
  // a first crop, and the windmill turns crops into seeds — so farming
  // bootstraps from foraging rather than from a shop purchase.
  bush: {
    sprite: 'tile_bush', tier: 0, tool: 'hands', hp: 2, energy: 2,
    drops: [
      { item: 'berries', min: 1, max: 3, chance: 1 },
      { item: 'fiber', min: 1, max: 1, chance: 0.2 },
      { item: 'beet', min: 1, max: 1, chance: 0.2 },
      { item: 'pumpkin', min: 1, max: 1, chance: 0.08 },
    ],
    respawnTicks: Math.round(R * 0.8), size: [1, 1], biomes: ['grass', 'winter'], weight: 22, xp: 2,
  },
  flower_patch: {
    sprite: 'tile_flower_patch', tier: 0, tool: 'hands', hp: 2, energy: 2,
    drops: [
      { item: 'flowers', min: 1, max: 3, chance: 1 },
      { item: 'wheat', min: 1, max: 1, chance: 0.25 },
    ],
    respawnTicks: Math.round(R * 0.8), size: [1, 1], biomes: ['grass', 'desert', 'winter'], weight: 20, xp: 2,
  },
  fiber_plant: {
    sprite: 'tile_fiber_plant', tier: 0, tool: 'hands', hp: 2, energy: 2,
    drops: [
      { item: 'fiber', min: 2, max: 4, chance: 1 },
      { item: 'cotton', min: 1, max: 1, chance: 0.25 },
    ],
    respawnTicks: Math.round(R * 0.8), size: [1, 1], biomes: ['grass', 'desert'], weight: 24, xp: 2,
  },
  cactus: {
    sprite: 'tile_cactus', tier: 1, tool: 'hands', hp: 3, energy: 3,
    drops: [
      { item: 'cactus_fruit', min: 1, max: 2, chance: 1 },
      { item: 'fiber', min: 1, max: 2, chance: 0.3 },
    ],
    respawnTicks: R, size: [1, 1], biomes: ['desert'], weight: 18, xp: 4,
  },
  pepper_plant: {
    sprite: 'tile_pepper_plant', tier: 2, tool: 'hands', hp: 3, energy: 3,
    drops: [{ item: 'hot_pepper', min: 1, max: 2, chance: 1 }],
    respawnTicks: R, size: [1, 1], biomes: ['desert', 'fire'], weight: 12, xp: 7,
  },
  lavender_patch: {
    sprite: 'tile_lavender_patch', tier: 1, tool: 'hands', hp: 3, energy: 3,
    drops: [
      { item: 'lavender', min: 1, max: 2, chance: 1 },
      { item: 'flowers', min: 1, max: 2, chance: 0.4 },
    ],
    respawnTicks: R, size: [1, 1], biomes: ['winter'], weight: 16, xp: 5,
  },
  nightshade_patch: {
    sprite: 'tile_nightshade_patch', tier: 3, tool: 'hands', hp: 4, energy: 4,
    drops: [
      { item: 'nightshade', min: 1, max: 2, chance: 1 },
      { item: 'ectoplasm', min: 1, max: 1, chance: 0.1 },
    ],
    respawnTicks: Math.round(R * 1.4), size: [1, 1], biomes: ['graveyard'], weight: 14, xp: 12,
  },
  cinderbloom_patch: {
    sprite: 'tile_cinderbloom_patch', tier: 3, tool: 'hands', hp: 4, energy: 4,
    drops: [
      { item: 'cinderbloom', min: 1, max: 2, chance: 1 },
      { item: 'hot_pepper', min: 1, max: 1, chance: 0.2 },
    ],
    respawnTicks: Math.round(R * 1.4), size: [1, 1], biomes: ['fire'], weight: 14, xp: 13,
  },
  void_rose_patch: {
    sprite: 'tile_void_rose_patch', tier: 5, tool: 'hands', hp: 6, energy: 5,
    drops: [
      { item: 'void_rose', min: 1, max: 2, chance: 1 },
      { item: 'voidstone', min: 1, max: 1, chance: 0.2 },
    ],
    respawnTicks: Math.round(R * 2), size: [1, 1], biomes: ['void'], weight: 10, xp: 26,
  },

  // --- Archaeology sources -------------------------------------------------
  dig_spot: {
    sprite: 'tile_dig_spot', tier: 1, tool: 'shovel', hp: 3, energy: 4,
    drops: [
      { item: 'sand', min: 1, max: 3, chance: 0.7 },
      { item: 'clay', min: 1, max: 2, chance: 0.6 },
      { item: 'stone', min: 1, max: 2, chance: 0.3 },
      { item: 'bone', min: 1, max: 2, chance: 0.3 },
      { item: 'onyx_relic', min: 1, max: 1, chance: 0.02 },
      { item: 'fossil', min: 1, max: 1, chance: 0.04 },
      { item: 'sphinx', min: 1, max: 1, chance: 0.03 },
      { item: 'frozen_relic', min: 1, max: 1, chance: 0.03 },
      { item: 'dino_egg', min: 1, max: 1, chance: 0.02 },
      { item: 'kapala', min: 1, max: 1, chance: 0.02 },
    ],
    respawnTicks: Math.round(R * 1.5), size: [1, 1],
    biomes: ['grass', 'desert', 'winter', 'graveyard', 'fire'], weight: 12, xp: 6,
  },
  fishing_spot: {
    sprite: 'tile_fishing_spot', tier: 1, tool: 'fishing_rod', hp: 3, energy: 4,
    drops: [
      { item: 'fish', min: 1, max: 2, chance: 0.8 },
      { item: 'squid', min: 1, max: 1, chance: 0.25 },
      { item: 'jellyfish', min: 1, max: 1, chance: 0.12 },
      { item: 'anchor', min: 1, max: 1, chance: 0.03 },
      { item: 'skeleton_fish', min: 1, max: 1, chance: 0.03 },
      { item: 'sunken_ankh', min: 1, max: 1, chance: 0.02 },
      { item: 'lava_eel', min: 1, max: 1, chance: 0.02 },
      { item: 'krakens_eye', min: 1, max: 1, chance: 0.015 },
    ],
    respawnTicks: Math.round(R * 1.5), size: [1, 1], biomes: ALL_BIOMES, weight: 10, xp: 6,
  },
};

export const NODES: Record<NodeId, ResourceNodeDef> = Object.fromEntries(
  (Object.keys(NODE_SPECS) as NodeId[]).map((id) => [
    id,
    { ...NODE_SPECS[id], id, name: t(`node.${id}.name`), desc: t(`node.${id}.desc`) },
  ]),
) as Record<NodeId, ResourceNodeDef>;

// ---------------------------------------------------------------------------
// Tiny lookups
// ---------------------------------------------------------------------------

export function nodesInBiome(biome: BiomeId): readonly ResourceNodeDef[] {
  return (Object.keys(NODES) as NodeId[])
    .map((id) => NODES[id])
    .filter((n) => n.biomes.length === 0 || n.biomes.includes(biome));
}

/** Total spawn weight of a biome, for worldgen's weighted pick. */
export function biomeSpawnWeight(biome: BiomeId): number {
  return nodesInBiome(biome).reduce((sum, n) => sum + n.weight, 0);
}
