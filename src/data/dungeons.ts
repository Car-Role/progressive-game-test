/**
 * The 4 dungeons and the 5 shrines.
 *
 * Every dungeon pays out a Seal, an elemental Rod and a Heart Container on
 * first clear, through the shared `Reward[]` union. That uniformity is the
 * point: "what did I get?" has one answer shape for dungeons, quests, puzzles,
 * bundles and feats, and one `grantRewards()` implementation behind it.
 *
 * The Skull Maze has no boss. It is the odd one out on purpose — a pure
 * navigation dungeon between the two combat gauntlets, so the run of
 * boss-fight-then-boss-fight-then-boss-fight is broken by something that tests
 * a different skill.
 *
 * There are 5 shrines, not 6, because the Void is `portalOnly` and has no grid
 * parcel to place one on.
 */

import type { BiomeId, DungeonId } from './ids/world';
import type { DungeonDef, ShrineDef } from './schema/content';
import { BALANCE } from './balance';
import { t } from '../core/types';

// ---------------------------------------------------------------------------
// Dungeons
// ---------------------------------------------------------------------------

export const DUNGEONS: Record<DungeonId, DungeonDef> = {
  ancient_tomb: {
    id: 'ancient_tomb',
    name: t('dungeon.ancient_tomb.name'),
    desc: t('dungeon.ancient_tomb.desc'),
    biome: 'desert',
    boss: 'thunder_elemental',
    depth: 8,
    enemies: ['sand_snake', 'scorpion', 'skeleton', 'skeleton_archer'],
    tileset: 'desert',
    music: 'music_dungeon_ancient_tomb',
    rewards: [
      { r: 'item', item: 'seal_ancient', n: 1 },
      { r: 'item', item: 'rod_thunder', n: 1 },
      { r: 'item', item: 'heart_container', n: 1 },
      { r: 'xp', n: 1200 },
      { r: 'coins', n: 2000 },
    ],
    puzzles: ['ancient_galaxy', 'single_battery'],
  },

  crystal_cave: {
    id: 'crystal_cave',
    name: t('dungeon.crystal_cave.name'),
    desc: t('dungeon.crystal_cave.desc'),
    biome: 'winter',
    boss: 'greater_ice_wizard',
    depth: 10,
    enemies: ['ice_bat', 'frost_slime', 'ghost'],
    tileset: 'winter',
    music: 'music_dungeon_crystal_cave',
    rewards: [
      { r: 'item', item: 'seal_frozen', n: 1 },
      { r: 'item', item: 'rod_ice', n: 1 },
      { r: 'item', item: 'heart_container', n: 1 },
      { r: 'xp', n: 1800 },
      { r: 'coins', n: 3000 },
    ],
    puzzles: ['frozen_galaxy', 'frozen_chest'],
  },

  skull_maze: {
    id: 'skull_maze',
    name: t('dungeon.skull_maze.name'),
    desc: t('dungeon.skull_maze.desc'),
    biome: 'graveyard',
    /** No boss: the maze itself is the encounter. */
    boss: null,
    depth: 14,
    enemies: ['skeleton', 'skeleton_archer', 'ghost', 'undead_boar'],
    tileset: 'graveyard',
    music: 'music_dungeon_skull_maze',
    rewards: [
      { r: 'item', item: 'seal_skull', n: 1 },
      { r: 'item', item: 'rod_necro', n: 1 },
      { r: 'item', item: 'heart_container', n: 1 },
      { r: 'xp', n: 1500 },
      { r: 'coins', n: 2500 },
    ],
    puzzles: ['skull_galaxy', 'dark_bells', 'proximity_spikes'],
  },

  fire_temple: {
    id: 'fire_temple',
    name: t('dungeon.fire_temple.name'),
    desc: t('dungeon.fire_temple.desc'),
    biome: 'fire',
    boss: 'great_demon',
    depth: 12,
    enemies: ['flaming_skull', 'demon', 'fire_elemental'],
    tileset: 'fire',
    music: 'music_dungeon_fire_temple',
    rewards: [
      { r: 'item', item: 'seal_fire', n: 1 },
      { r: 'item', item: 'rod_fire', n: 1 },
      { r: 'item', item: 'heart_container', n: 1 },
      { r: 'xp', n: 2600 },
      { r: 'coins', n: 4500 },
    ],
    puzzles: ['fire_galaxy', 'coded_switches', 'lights_out'],
  },
};

// ---------------------------------------------------------------------------
// Shrines
// ---------------------------------------------------------------------------

/**
 * Shrine cooldowns grow per use but are CAPPED.
 *
 * Uncapped growth is what made shrines effectively single-use in the game this
 * one succeeds: the second visit cost twenty minutes and the third cost an
 * evening, so players simply stopped visiting. Capping the growth turns a
 * shrine into a recurring stop on a route, which is what it was always meant to
 * be. `content.test.ts` asserts the cap holds for any number of uses.
 */
const COOLDOWN = {
  baseCooldownTicks: BALANCE.shrine.baseCooldownTicks,
  cooldownGrowth: BALANCE.shrine.growth,
  cooldownCapTicks: BALANCE.shrine.cooldownCapTicks,
} as const;

const BUFF_TICKS = BALANCE.shrine.buffDurationTicks;

export const SHRINES: readonly ShrineDef[] = [
  {
    id: 'shrine_grass',
    name: t('shrine.grass.name'),
    desc: t('shrine.grass.desc'),
    biome: 'grass',
    sprite: 'icon_foraging',
    blessings: [
      {
        weight: 40,
        rewards: [
          { r: 'buff', tag: 'shrine', ticks: BUFF_TICKS, mods: [{ stat: 'gatherYield', op: 'mul', value: 1.5 }] },
        ],
      },
      {
        weight: 30,
        rewards: [
          { r: 'buff', tag: 'shrine', ticks: BUFF_TICKS, mods: [{ stat: 'moveSpeed', op: 'mul', value: 1.25 }] },
        ],
      },
      { weight: 20, rewards: [{ r: 'coins', n: 300 }] },
      { weight: 10, rewards: [{ r: 'item', item: 'emerald', n: 2 }, { r: 'xp', n: 150 }] },
    ],
    ...COOLDOWN,
  },
  {
    id: 'shrine_desert',
    name: t('shrine.desert.name'),
    desc: t('shrine.desert.desc'),
    biome: 'desert',
    sprite: 'icon_optics',
    blessings: [
      {
        weight: 40,
        rewards: [
          { r: 'buff', tag: 'shrine', ticks: BUFF_TICKS, mods: [{ stat: 'digYield', op: 'mul', value: 1.6 }] },
        ],
      },
      {
        weight: 30,
        rewards: [
          { r: 'buff', tag: 'shrine', ticks: BUFF_TICKS, mods: [{ stat: 'archaeologyChance', op: 'mul', value: 1.5 }] },
        ],
      },
      { weight: 20, rewards: [{ r: 'coins', n: 700 }] },
      { weight: 10, rewards: [{ r: 'item', item: 'topaz', n: 2 }, { r: 'xp', n: 300 }] },
    ],
    ...COOLDOWN,
  },
  {
    id: 'shrine_winter',
    name: t('shrine.winter.name'),
    desc: t('shrine.winter.desc'),
    biome: 'winter',
    sprite: 'icon_reagency',
    blessings: [
      {
        weight: 40,
        rewards: [
          { r: 'buff', tag: 'shrine', ticks: BUFF_TICKS, mods: [{ stat: 'oreYield', op: 'mul', value: 1.6 }] },
        ],
      },
      {
        weight: 30,
        rewards: [
          { r: 'buff', tag: 'shrine', ticks: BUFF_TICKS, mods: [{ stat: 'gemChance', op: 'mul', value: 2 }] },
        ],
      },
      { weight: 20, rewards: [{ r: 'coins', n: 1200 }] },
      { weight: 10, rewards: [{ r: 'item', item: 'crystal', n: 5 }, { r: 'xp', n: 500 }] },
    ],
    ...COOLDOWN,
  },
  {
    id: 'shrine_graveyard',
    name: t('shrine.graveyard.name'),
    desc: t('shrine.graveyard.desc'),
    biome: 'graveyard',
    sprite: 'icon_faith',
    blessings: [
      {
        weight: 40,
        rewards: [
          { r: 'buff', tag: 'shrine', ticks: BUFF_TICKS, mods: [{ stat: 'attackDamage', op: 'mul', value: 1.4 }] },
        ],
      },
      {
        weight: 30,
        rewards: [
          { r: 'buff', tag: 'shrine', ticks: BUFF_TICKS, mods: [{ stat: 'enemyDropRate', op: 'mul', value: 1.75 }] },
        ],
      },
      { weight: 20, rewards: [{ r: 'coins', n: 1800 }] },
      { weight: 10, rewards: [{ r: 'item', item: 'ectoplasm', n: 6 }, { r: 'xp', n: 800 }] },
    ],
    ...COOLDOWN,
  },
  {
    id: 'shrine_fire',
    name: t('shrine.fire.name'),
    desc: t('shrine.fire.desc'),
    biome: 'fire',
    sprite: 'icon_thaumaturgy',
    blessings: [
      {
        weight: 40,
        rewards: [
          { r: 'buff', tag: 'shrine', ticks: BUFF_TICKS, mods: [{ stat: 'critChance', op: 'add', value: 0.2 }] },
        ],
      },
      {
        weight: 30,
        rewards: [
          { r: 'buff', tag: 'shrine', ticks: BUFF_TICKS, mods: [{ stat: 'structureSpeed', op: 'mul', value: 1.5 }] },
        ],
      },
      { weight: 20, rewards: [{ r: 'coins', n: 3000 }] },
      { weight: 10, rewards: [{ r: 'item', item: 'demon_horn', n: 5 }, { r: 'xp', n: 1400 }] },
    ],
    ...COOLDOWN,
  },
];

/**
 * Cooldown after `uses` visits. Geometric growth, hard-capped.
 *
 * Exported so the shrine system and the test share one curve rather than two
 * that agree today.
 */
export function shrineCooldownTicks(def: ShrineDef, uses: number): number {
  const raw = def.baseCooldownTicks * Math.pow(def.cooldownGrowth, Math.max(0, uses));
  return Math.min(raw, def.cooldownCapTicks);
}

/** Grid biomes that host a shrine. The Void is portal-only and hosts none. */
export const SHRINE_BIOMES: readonly BiomeId[] = SHRINES.map((s) => s.biome);
