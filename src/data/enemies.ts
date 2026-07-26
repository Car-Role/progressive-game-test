/**
 * The 16 regular enemies and 6 bosses.
 *
 * HP and damage are banded strictly by `tier`, and the biome order
 * (grass → desert → winter → graveyard → fire → void) walks those tiers in
 * ascending order. That makes the difficulty curve a property the tests can
 * assert rather than a claim in a design doc: `content.test.ts` checks that the
 * weakest enemy of tier N out-stats the strongest of tier N-1.
 *
 * AI is an `AiProfile`, not a class. One behaviour tree
 * (idle → wander → chase → attack → flee) reads these numbers; sixteen bespoke
 * AI classes would be sixteen places for the same bug.
 *
 * SPRITES: the asset pipeline emits no `boss_*` domain yet, so each boss points
 * at its lesser cousin's `mon_*` frame, scaled up by `size`. That is also how
 * the bosses read thematically — the Slime King IS a very large slime.
 */

import type { BossId, EnemyId, RegularEnemyId } from './ids/world';
import type { AiProfile, BossDef, EnemyDef } from './schema/world';
import { t } from '../core/types';

// ---------------------------------------------------------------------------
// AI profile helpers — the four archetypes, tuned per enemy at the call site
// ---------------------------------------------------------------------------

const melee = (speed: number, aggro: number, period: number, flee = 0): AiProfile => ({
  kind: 'melee',
  aggroRange: aggro,
  attackRange: 1,
  attackPeriodTicks: period,
  speed,
  fleeBelow: flee,
  leashRange: 14,
});

const charger = (speed: number, aggro: number, period: number): AiProfile => ({
  kind: 'charger',
  aggroRange: aggro,
  attackRange: 2,
  attackPeriodTicks: period,
  speed,
  fleeBelow: 0,
  leashRange: 18,
});

const flyer = (speed: number, aggro: number, period: number): AiProfile => ({
  kind: 'flyer',
  aggroRange: aggro,
  attackRange: 1,
  attackPeriodTicks: period,
  speed,
  fleeBelow: 0.15,
  leashRange: 22,
});

// ---------------------------------------------------------------------------
// Regular enemies
// ---------------------------------------------------------------------------

const REGULAR_ENEMIES: Record<RegularEnemyId, EnemyDef> = {
  // --- tier 0: the starting land ------------------------------------------
  larva: {
    id: 'larva',
    name: t('enemy.larva.name'),
    desc: t('enemy.larva.desc'),
    sprite: 'mon_larva',
    tier: 0,
    hp: 10,
    damage: 2,
    element: 'physical',
    ai: melee(38, 5, 42, 0.2),
    drops: [{ item: 'jelly', min: 1, max: 2, chance: 0.7 }],
    coinDrop: [1, 3],
    xp: 3,
    biomes: ['grass'],
    weight: 30,
    size: [1, 1],
  },
  slime: {
    id: 'slime',
    name: t('enemy.slime.name'),
    desc: t('enemy.slime.desc'),
    sprite: 'mon_slime',
    tier: 0,
    hp: 14,
    damage: 3,
    element: 'physical',
    ai: melee(44, 6, 40),
    drops: [
      { item: 'jelly', min: 1, max: 3, chance: 0.85 },
      { item: 'topaz', min: 1, max: 1, chance: 0.02 },
    ],
    coinDrop: [1, 4],
    xp: 4,
    biomes: ['grass', 'desert'],
    weight: 34,
    size: [1, 1],
  },

  // --- tier 1: grass mid / desert -----------------------------------------
  wild_boar: {
    id: 'wild_boar',
    name: t('enemy.wild_boar.name'),
    desc: t('enemy.wild_boar.desc'),
    sprite: 'mon_wild_boar',
    tier: 1,
    hp: 26,
    damage: 6,
    element: 'physical',
    ai: charger(78, 8, 66),
    drops: [
      { item: 'raw_meat', min: 1, max: 2, chance: 0.8 },
      { item: 'leather', min: 1, max: 1, chance: 0.25 },
    ],
    coinDrop: [3, 8],
    xp: 9,
    biomes: ['grass'],
    weight: 18,
    size: [2, 1],
  },
  sand_snake: {
    id: 'sand_snake',
    name: t('enemy.sand_snake.name'),
    desc: t('enemy.sand_snake.desc'),
    sprite: 'mon_sand_snake',
    tier: 1,
    hp: 28,
    damage: 7,
    element: 'physical',
    ai: melee(62, 7, 34),
    drops: [
      { item: 'leather', min: 1, max: 2, chance: 0.4 },
      { item: 'sand', min: 1, max: 3, chance: 0.5 },
    ],
    coinDrop: [3, 9],
    xp: 10,
    biomes: ['desert'],
    weight: 26,
    size: [1, 1],
  },
  undead_boar: {
    id: 'undead_boar',
    name: t('enemy.undead_boar.name'),
    desc: t('enemy.undead_boar.desc'),
    sprite: 'mon_undead_boar',
    tier: 1,
    hp: 30,
    damage: 7,
    element: 'necro',
    ai: charger(84, 9, 62),
    drops: [
      { item: 'bone', min: 1, max: 3, chance: 0.85 },
      { item: 'raw_meat', min: 1, max: 1, chance: 0.3 },
    ],
    coinDrop: [4, 10],
    xp: 12,
    biomes: ['graveyard'],
    weight: 16,
    /** The graveyard set only walks after dark; daylight is a safe window. */
    nocturnal: true,
    size: [2, 1],
  },
  scorpion: {
    id: 'scorpion',
    name: t('enemy.scorpion.name'),
    desc: t('enemy.scorpion.desc'),
    sprite: 'mon_scorpion',
    tier: 1,
    hp: 34,
    damage: 9,
    element: 'physical',
    ai: melee(54, 6, 30),
    drops: [
      { item: 'leather', min: 1, max: 1, chance: 0.35 },
      { item: 'ruby', min: 1, max: 1, chance: 0.03 },
    ],
    coinDrop: [4, 11],
    xp: 13,
    biomes: ['desert'],
    weight: 22,
    size: [1, 1],
  },

  // --- tier 2: winter / graveyard -----------------------------------------
  ice_bat: {
    id: 'ice_bat',
    name: t('enemy.ice_bat.name'),
    desc: t('enemy.ice_bat.desc'),
    sprite: 'mon_ice_bat',
    tier: 2,
    hp: 48,
    damage: 11,
    element: 'ice',
    ai: flyer(96, 10, 36),
    drops: [
      { item: 'crystal', min: 1, max: 2, chance: 0.4 },
      { item: 'raw_meat', min: 1, max: 1, chance: 0.2 },
    ],
    coinDrop: [6, 14],
    xp: 18,
    biomes: ['winter'],
    weight: 24,
    size: [1, 1],
  },
  skeleton_archer: {
    id: 'skeleton_archer',
    name: t('enemy.skeleton_archer.name'),
    desc: t('enemy.skeleton_archer.desc'),
    sprite: 'mon_skeleton_archer',
    tier: 2,
    hp: 52,
    damage: 13,
    element: 'physical',
    ai: {
      kind: 'ranged',
      aggroRange: 12,
      attackRange: 9,
      attackPeriodTicks: 54,
      speed: 40,
      fleeBelow: 0.25,
      leashRange: 12,
      projectile: { sprite: 'res_bone', speed: 190 },
    },
    drops: [
      { item: 'bone', min: 2, max: 4, chance: 0.9 },
      { item: 'bow_bone', min: 1, max: 1, chance: 0.02 },
    ],
    coinDrop: [7, 16],
    xp: 21,
    biomes: ['graveyard'],
    weight: 18,
    nocturnal: true,
    size: [1, 1],
  },
  frost_slime: {
    id: 'frost_slime',
    name: t('enemy.frost_slime.name'),
    desc: t('enemy.frost_slime.desc'),
    sprite: 'mon_frost_slime',
    tier: 2,
    hp: 56,
    damage: 13,
    element: 'ice',
    ai: melee(46, 7, 44),
    drops: [
      { item: 'jelly', min: 2, max: 4, chance: 0.9 },
      { item: 'crystal', min: 1, max: 1, chance: 0.18 },
    ],
    coinDrop: [7, 15],
    xp: 22,
    biomes: ['winter'],
    weight: 28,
    size: [1, 1],
  },
  skeleton: {
    id: 'skeleton',
    name: t('enemy.skeleton.name'),
    desc: t('enemy.skeleton.desc'),
    sprite: 'mon_skeleton',
    tier: 2,
    hp: 60,
    damage: 15,
    element: 'necro',
    ai: melee(58, 9, 38),
    drops: [
      { item: 'bone', min: 2, max: 5, chance: 0.95 },
      { item: 'silver_ore', min: 1, max: 1, chance: 0.08 },
    ],
    coinDrop: [8, 18],
    xp: 24,
    biomes: ['graveyard'],
    weight: 30,
    nocturnal: true,
    size: [1, 1],
  },

  // --- tier 3: late graveyard / early fire ---------------------------------
  ghost: {
    id: 'ghost',
    name: t('enemy.ghost.name'),
    desc: t('enemy.ghost.desc'),
    sprite: 'mon_ghost',
    tier: 3,
    hp: 80,
    damage: 18,
    element: 'necro',
    ai: flyer(70, 11, 46),
    drops: [
      { item: 'ectoplasm', min: 1, max: 3, chance: 0.85 },
      { item: 'amethyst', min: 1, max: 1, chance: 0.05 },
    ],
    coinDrop: [10, 22],
    xp: 34,
    biomes: ['graveyard'],
    weight: 20,
    nocturnal: true,
    size: [1, 1],
  },
  flaming_skull: {
    id: 'flaming_skull',
    name: t('enemy.flaming_skull.name'),
    desc: t('enemy.flaming_skull.desc'),
    sprite: 'mon_flaming_skull',
    tier: 3,
    hp: 92,
    damage: 21,
    element: 'fire',
    ai: charger(110, 10, 50),
    drops: [
      { item: 'bone', min: 1, max: 3, chance: 0.6 },
      { item: 'coal', min: 1, max: 3, chance: 0.5 },
    ],
    coinDrop: [12, 25],
    xp: 40,
    biomes: ['fire'],
    weight: 24,
    size: [1, 1],
  },

  // --- tier 4: fire ---------------------------------------------------------
  demon: {
    id: 'demon',
    name: t('enemy.demon.name'),
    desc: t('enemy.demon.desc'),
    sprite: 'mon_demon',
    tier: 4,
    hp: 140,
    damage: 27,
    element: 'fire',
    ai: melee(72, 11, 40, 0),
    drops: [
      { item: 'demon_horn', min: 1, max: 2, chance: 0.75 },
      { item: 'ruby', min: 1, max: 1, chance: 0.1 },
    ],
    coinDrop: [18, 36],
    xp: 60,
    biomes: ['fire', 'void'],
    weight: 26,
    size: [1, 2],
  },
  fire_elemental: {
    id: 'fire_elemental',
    name: t('enemy.fire_elemental.name'),
    desc: t('enemy.fire_elemental.desc'),
    sprite: 'mon_fire_elemental',
    tier: 4,
    hp: 155,
    damage: 30,
    element: 'fire',
    ai: {
      kind: 'ranged',
      aggroRange: 13,
      attackRange: 8,
      attackPeriodTicks: 58,
      speed: 44,
      fleeBelow: 0,
      leashRange: 12,
      projectile: { sprite: 'res_ruby', speed: 165 },
    },
    drops: [
      { item: 'coal', min: 2, max: 5, chance: 0.8 },
      { item: 'cinderbloom', min: 1, max: 2, chance: 0.3 },
    ],
    coinDrop: [20, 40],
    xp: 68,
    biomes: ['fire'],
    weight: 20,
    size: [1, 1],
  },

  // --- tier 5: void ---------------------------------------------------------
  watcher: {
    id: 'watcher',
    name: t('enemy.watcher.name'),
    desc: t('enemy.watcher.desc'),
    sprite: 'mon_watcher',
    tier: 5,
    hp: 240,
    damage: 38,
    element: 'void',
    /**
     * Stationary rather than ranged so the behaviour tree never chases: the
     * Watcher is a turret the player chooses to approach, which is what makes
     * the void's open rounds readable instead of a swarm.
     */
    ai: {
      kind: 'stationary',
      aggroRange: 14,
      attackRange: 11,
      attackPeriodTicks: 48,
      speed: 0,
      fleeBelow: 0,
      leashRange: 0,
      projectile: { sprite: 'res_void_shard', speed: 210 },
    },
    drops: [
      { item: 'void_shard', min: 2, max: 4, chance: 0.85 },
      { item: 'voidstone', min: 1, max: 2, chance: 0.4 },
    ],
    coinDrop: [30, 60],
    xp: 110,
    biomes: ['void'],
    weight: 16,
    size: [1, 1],
  },
  void_spirit: {
    id: 'void_spirit',
    name: t('enemy.void_spirit.name'),
    desc: t('enemy.void_spirit.desc'),
    sprite: 'mon_void_spirit',
    tier: 5,
    hp: 280,
    damage: 44,
    element: 'void',
    ai: flyer(102, 15, 34),
    drops: [
      { item: 'void_shard', min: 3, max: 6, chance: 0.9 },
      { item: 'ectoplasm', min: 1, max: 3, chance: 0.5 },
      { item: 'void_steel', min: 1, max: 1, chance: 0.04 },
    ],
    coinDrop: [36, 72],
    xp: 130,
    biomes: ['void'],
    weight: 24,
    size: [1, 1],
  },
};

// ---------------------------------------------------------------------------
// Bosses
// ---------------------------------------------------------------------------

/**
 * Every boss has at least two phases at strictly declining health fractions,
 * and every phase change is telegraphed. The telegraph is the design point: a
 * boss that silently doubles its attack speed reads as an unfair spike, while
 * the same change with 900ms of wind-up reads as an escalation the player is
 * invited to answer.
 */
export const BOSSES: Record<BossId, BossDef> = {
  slime_king: {
    id: 'slime_king',
    name: t('boss.slime_king.name'),
    desc: t('boss.slime_king.desc'),
    sprite: 'mon_slime',
    tier: 2,
    hp: 900,
    damage: 18,
    element: 'physical',
    isBoss: true,
    ai: {
      kind: 'summoner',
      aggroRange: 16,
      attackRange: 2,
      attackPeriodTicks: 60,
      speed: 40,
      fleeBelow: 0,
      leashRange: 26,
    },
    drops: [{ item: 'jelly', min: 10, max: 20, chance: 1 }],
    guaranteed: [
      { item: 'jelly', n: 25 },
      { item: 'legendary_gem', n: 1 },
      { item: 'pickaxe_slimy', n: 1 },
    ],
    coinDrop: [200, 400],
    xp: 420,
    biomes: ['grass'],
    weight: 0,
    size: [3, 3],
    musicKey: 'music_boss_slime_king',
    phases: [
      { atHealthFrac: 1, mods: [], telegraphMs: 600 },
      {
        atHealthFrac: 0.6,
        mods: [{ stat: 'moveSpeed', op: 'mul', value: 1.3 }],
        summons: [{ enemy: 'slime', n: 3 }],
        telegraphMs: 900,
      },
      {
        atHealthFrac: 0.25,
        mods: [
          { stat: 'attackDamage', op: 'mul', value: 1.4 },
          { stat: 'attackSpeed', op: 'mul', value: 1.25 },
        ],
        summons: [{ enemy: 'larva', n: 5 }],
        telegraphMs: 1200,
      },
    ],
  },

  skeleton_king: {
    id: 'skeleton_king',
    name: t('boss.skeleton_king.name'),
    desc: t('boss.skeleton_king.desc'),
    sprite: 'mon_skeleton',
    tier: 3,
    hp: 1600,
    damage: 26,
    element: 'necro',
    isBoss: true,
    ai: {
      kind: 'summoner',
      aggroRange: 18,
      attackRange: 2,
      attackPeriodTicks: 46,
      speed: 62,
      fleeBelow: 0,
      leashRange: 28,
    },
    drops: [{ item: 'bone', min: 15, max: 25, chance: 1 }],
    guaranteed: [
      { item: 'bone', n: 30 },
      { item: 'bow_skull', n: 1 },
      { item: 'silver_bar', n: 8 },
    ],
    coinDrop: [400, 750],
    xp: 780,
    biomes: ['graveyard'],
    weight: 0,
    size: [2, 3],
    musicKey: 'music_boss_skeleton_king',
    phases: [
      { atHealthFrac: 1, mods: [], telegraphMs: 600 },
      {
        atHealthFrac: 0.55,
        mods: [{ stat: 'attackSpeed', op: 'mul', value: 1.3 }],
        summons: [{ enemy: 'skeleton', n: 4 }],
        telegraphMs: 1000,
      },
      {
        atHealthFrac: 0.25,
        mods: [
          { stat: 'damageReduction', op: 'add', value: 0.2 },
          { stat: 'attackDamage', op: 'mul', value: 1.3 },
        ],
        summons: [{ enemy: 'skeleton_archer', n: 3 }],
        telegraphMs: 1400,
      },
    ],
  },

  thunder_elemental: {
    id: 'thunder_elemental',
    name: t('boss.thunder_elemental.name'),
    desc: t('boss.thunder_elemental.desc'),
    sprite: 'mon_fire_elemental',
    tier: 3,
    hp: 2000,
    damage: 31,
    element: 'thunder',
    isBoss: true,
    ai: {
      kind: 'ranged',
      aggroRange: 20,
      attackRange: 11,
      attackPeriodTicks: 50,
      speed: 52,
      fleeBelow: 0,
      leashRange: 30,
      projectile: { sprite: 'res_topaz', speed: 240 },
    },
    drops: [{ item: 'topaz', min: 3, max: 6, chance: 1 }],
    guaranteed: [
      { item: 'ancient_seal', n: 1 },
      { item: 'gold_bar', n: 10 },
      { item: 'topaz', n: 5 },
    ],
    coinDrop: [600, 1000],
    xp: 950,
    biomes: ['desert'],
    weight: 0,
    size: [2, 2],
    musicKey: 'music_boss_thunder_elemental',
    phases: [
      { atHealthFrac: 1, mods: [], telegraphMs: 700 },
      {
        atHealthFrac: 0.6,
        mods: [
          { stat: 'projectileCount', op: 'add', value: 2 },
          { stat: 'projectileSpeed', op: 'mul', value: 1.2 },
        ],
        telegraphMs: 1100,
      },
      {
        atHealthFrac: 0.3,
        mods: [
          { stat: 'attackSpeed', op: 'mul', value: 1.5 },
          { stat: 'moveSpeed', op: 'mul', value: 1.4 },
        ],
        summons: [{ enemy: 'sand_snake', n: 4 }],
        telegraphMs: 1500,
      },
    ],
  },

  greater_ice_wizard: {
    id: 'greater_ice_wizard',
    name: t('boss.greater_ice_wizard.name'),
    desc: t('boss.greater_ice_wizard.desc'),
    sprite: 'mon_frost_slime',
    tier: 4,
    hp: 2800,
    damage: 37,
    element: 'ice',
    isBoss: true,
    ai: {
      kind: 'ranged',
      aggroRange: 20,
      attackRange: 10,
      attackPeriodTicks: 56,
      speed: 48,
      fleeBelow: 0,
      leashRange: 30,
      projectile: { sprite: 'res_crystal', speed: 175 },
    },
    drops: [{ item: 'crystal', min: 6, max: 12, chance: 1 }],
    guaranteed: [
      { item: 'frozen_seal', n: 1 },
      { item: 'crystal', n: 15 },
      { item: 'mithril_bar', n: 5 },
    ],
    coinDrop: [900, 1500],
    xp: 1400,
    biomes: ['winter'],
    weight: 0,
    size: [2, 3],
    musicKey: 'music_boss_greater_ice_wizard',
    phases: [
      { atHealthFrac: 1, mods: [], telegraphMs: 700 },
      {
        atHealthFrac: 0.65,
        mods: [{ stat: 'projectileCount', op: 'add', value: 3 }],
        summons: [{ enemy: 'ice_bat', n: 4 }],
        telegraphMs: 1200,
      },
      {
        atHealthFrac: 0.3,
        mods: [
          { stat: 'damageReduction', op: 'add', value: 0.25 },
          { stat: 'attackSpeed', op: 'mul', value: 1.45 },
        ],
        summons: [{ enemy: 'frost_slime', n: 3 }],
        telegraphMs: 1600,
      },
    ],
  },

  great_demon: {
    id: 'great_demon',
    name: t('boss.great_demon.name'),
    desc: t('boss.great_demon.desc'),
    sprite: 'mon_demon',
    tier: 5,
    hp: 4200,
    damage: 50,
    element: 'fire',
    isBoss: true,
    ai: {
      kind: 'melee',
      aggroRange: 22,
      attackRange: 3,
      attackPeriodTicks: 42,
      speed: 84,
      fleeBelow: 0,
      leashRange: 34,
    },
    drops: [{ item: 'demon_horn', min: 6, max: 12, chance: 1 }],
    guaranteed: [
      { item: 'fire_seal', n: 1 },
      { item: 'demon_horn', n: 20 },
      { item: 'royal_steel', n: 6 },
    ],
    coinDrop: [1500, 2400],
    xp: 2200,
    biomes: ['fire'],
    weight: 0,
    size: [3, 3],
    musicKey: 'music_boss_great_demon',
    phases: [
      { atHealthFrac: 1, mods: [], telegraphMs: 800 },
      {
        atHealthFrac: 0.6,
        mods: [
          { stat: 'attackRange', op: 'add', value: 2 },
          { stat: 'moveSpeed', op: 'mul', value: 1.25 },
        ],
        summons: [{ enemy: 'flaming_skull', n: 4 }],
        telegraphMs: 1300,
      },
      {
        atHealthFrac: 0.25,
        mods: [
          { stat: 'attackDamage', op: 'mul', value: 1.5 },
          { stat: 'lifesteal', op: 'add', value: 0.15 },
        ],
        summons: [{ enemy: 'demon', n: 2 }],
        telegraphMs: 1800,
      },
    ],
  },

  void_sovereign: {
    id: 'void_sovereign',
    name: t('boss.void_sovereign.name'),
    desc: t('boss.void_sovereign.desc'),
    sprite: 'mon_void_spirit',
    tier: 5,
    hp: 6500,
    damage: 62,
    element: 'void',
    isBoss: true,
    ai: {
      kind: 'summoner',
      aggroRange: 24,
      attackRange: 9,
      attackPeriodTicks: 44,
      speed: 76,
      fleeBelow: 0,
      leashRange: 40,
      projectile: { sprite: 'res_voidstone', speed: 200 },
    },
    drops: [{ item: 'void_shard', min: 15, max: 30, chance: 1 }],
    guaranteed: [
      { item: 'void_shard', n: 30 },
      { item: 'cosmic_steel', n: 5 },
      { item: 'heart_container', n: 1 },
    ],
    coinDrop: [3000, 5000],
    xp: 4000,
    biomes: ['void'],
    weight: 0,
    size: [3, 4],
    musicKey: 'music_boss_void_sovereign',
    phases: [
      { atHealthFrac: 1, mods: [], telegraphMs: 900 },
      {
        atHealthFrac: 0.7,
        mods: [{ stat: 'projectileCount', op: 'add', value: 2 }],
        summons: [{ enemy: 'watcher', n: 2 }],
        telegraphMs: 1300,
      },
      {
        atHealthFrac: 0.4,
        mods: [
          { stat: 'moveSpeed', op: 'mul', value: 1.35 },
          { stat: 'attackSpeed', op: 'mul', value: 1.4 },
        ],
        summons: [{ enemy: 'void_spirit', n: 3 }],
        telegraphMs: 1600,
      },
      {
        atHealthFrac: 0.15,
        mods: [
          { stat: 'damageReduction', op: 'add', value: 0.3 },
          { stat: 'attackDamage', op: 'mul', value: 1.6 },
        ],
        summons: [{ enemy: 'demon', n: 3 }],
        telegraphMs: 2000,
      },
    ],
  },
};

// ---------------------------------------------------------------------------
// The exhaustive table
// ---------------------------------------------------------------------------

/** Every enemy. `Record` over the union is what forbids a forgotten entry. */
export const ENEMIES: Record<EnemyId, EnemyDef> = {
  ...REGULAR_ENEMIES,
  ...BOSSES,
};

export function isBoss(id: EnemyId): boolean {
  return ENEMIES[id].isBoss === true;
}
