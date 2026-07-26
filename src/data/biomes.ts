/**
 * The six biomes and the six weather states.
 *
 * `tileset` is the key into `TILESETS` in `src/generated/assets.gen.ts`, so the
 * biome table and the baked autotile sheets cannot drift apart without a test
 * failing.
 *
 * MUSIC: `AUDIO` in `assets.gen.ts` is currently `{}` — the audio pass has not
 * run. Typing these as `AudioName` would therefore make every one of them a
 * compile error, so `BiomeDef.musicDay/musicNight` are plain strings and the
 * keys below follow the same mechanical convention the audio pipeline will
 * emit (`music_<biome>_<day|night>`, `amb_<biome>`). They resolve the moment
 * audio lands; until then the audio loader treats a miss as silence.
 *
 * The land-cost curve rises with biome difficulty and `gemChanceMul` rises with
 * it, so expanding outward is a decision with both a price and a payoff. All of
 * them flatten past `BALANCE.land.linearAfter` — unbounded land price is one of
 * the documented reasons players abandoned the game this one succeeds.
 */

import type { BiomeId, WeatherId } from './ids/world';
import type { BiomeDef, WeatherDef } from './schema/world';
import { t } from '../core/types';
import { BALANCE } from './balance';

// Weather duration bands, in ticks. Storms are short because they gate the Eye
// Statue puzzle and a long storm would make that puzzle a waiting game.
const SHORT: readonly [number, number] = [BALANCE.world.weatherCheckPeriodTicks, BALANCE.world.weatherCheckPeriodTicks * 2];
const LONG: readonly [number, number] = [BALANCE.world.weatherCheckPeriodTicks * 2, BALANCE.world.weatherCheckPeriodTicks * 4];

export const BIOMES: Record<BiomeId, BiomeDef> = {
  grass: {
    id: 'grass',
    name: t('biome.grass.name'),
    desc: t('biome.grass.desc'),
    tileset: 'grass',
    color: '#5aa14f',
    nodes: [
      'tree', 'rock', 'iron_rock', 'coal_rock', 'bush', 'flower_patch',
      'fiber_plant', 'dig_spot', 'fishing_spot',
    ],
    enemies: ['slime', 'larva', 'wild_boar'],
    weather: ['clear', 'rain', 'storm'],
    musicDay: 'music_grass_day',
    musicNight: 'music_grass_night',
    ambience: 'amb_grass',
    landCostBase: 100,
    landCostGrowth: 1.2,
    gemChanceMul: 1,
  },

  desert: {
    id: 'desert',
    name: t('biome.desert.name'),
    desc: t('biome.desert.desc'),
    tileset: 'desert',
    color: '#d9b26a',
    nodes: [
      'palm_tree', 'dead_tree', 'rock', 'iron_rock', 'gold_rock', 'cactus',
      'dig_spot', 'fishing_spot',
    ],
    enemies: ['sand_snake', 'scorpion', 'slime'],
    weather: ['clear', 'storm'],
    musicDay: 'music_desert_day',
    musicNight: 'music_desert_night',
    ambience: 'amb_desert',
    landCostBase: 260,
    landCostGrowth: 1.22,
    gemChanceMul: 1.4,
  },

  winter: {
    id: 'winter',
    name: t('biome.winter.name'),
    desc: t('biome.winter.desc'),
    tileset: 'winter',
    color: '#cfe6f2',
    nodes: [
      'pine_tree', 'rock', 'crystal_rock', 'mithril_rock', 'lavender_patch',
      'dig_spot', 'fishing_spot',
    ],
    enemies: ['ice_bat', 'frost_slime'],
    weather: ['clear', 'snow', 'storm'],
    musicDay: 'music_winter_day',
    musicNight: 'music_winter_night',
    ambience: 'amb_winter',
    landCostBase: 620,
    landCostGrowth: 1.24,
    gemChanceMul: 1.9,
  },

  graveyard: {
    id: 'graveyard',
    name: t('biome.graveyard.name'),
    desc: t('biome.graveyard.desc'),
    tileset: 'graveyard',
    color: '#6b6f8a',
    nodes: [
      'dead_tree', 'rock', 'coal_rock', 'iron_rock',
      'nightshade_patch', 'dig_spot', 'fishing_spot',
    ],
    enemies: ['skeleton', 'skeleton_archer', 'ghost', 'undead_boar'],
    weather: ['clear', 'rain', 'storm'],
    musicDay: 'music_graveyard_day',
    musicNight: 'music_graveyard_night',
    ambience: 'amb_graveyard',
    landCostBase: 1400,
    landCostGrowth: 1.26,
    gemChanceMul: 2.6,
  },

  fire: {
    id: 'fire',
    name: t('biome.fire.name'),
    desc: t('biome.fire.desc'),
    tileset: 'fire',
    color: '#c1462b',
    nodes: [
      'dead_tree', 'obsidian_rock', 'coal_rock', 'cinderbloom_patch',
      'pepper_plant', 'uranium_vein', 'dig_spot', 'fishing_spot',
    ],
    enemies: ['flaming_skull', 'demon', 'fire_elemental'],
    weather: ['clear', 'ashfall'],
    musicDay: 'music_fire_day',
    musicNight: 'music_fire_night',
    ambience: 'amb_fire',
    landCostBase: 3200,
    landCostGrowth: 1.28,
    gemChanceMul: 3.4,
  },

  void: {
    id: 'void',
    name: t('biome.void.name'),
    desc: t('biome.void.desc'),
    tileset: 'void',
    color: '#2b1f47',
    nodes: ['void_rock', 'void_rose_patch', 'uranium_vein'],
    enemies: ['watcher', 'void_spirit', 'demon'],
    weather: ['voidstorm', 'clear'],
    musicDay: 'music_void_day',
    musicNight: 'music_void_night',
    ambience: 'amb_void',
    landCostBase: 7500,
    landCostGrowth: 1.3,
    gemChanceMul: 5,
    /** No grid parcel: the Void is entered through the Portal, in rounds. */
    portalOnly: true,
  },
};

// ---------------------------------------------------------------------------
// Weather
// ---------------------------------------------------------------------------

/**
 * Weather carries `mods` even though weather effects are scoped out of the
 * first playable pass. Enabling them later is then an integrator flipping a
 * flag, not a schema change that invalidates every consumer.
 */
export const WEATHER: Record<WeatherId, WeatherDef> = {
  clear: {
    id: 'clear',
    name: t('weather.clear.name'),
    desc: t('weather.clear.desc'),
    particle: null,
    tint: null,
    mods: [],
    durationTicks: LONG,
    weight: 100,
    biomes: ['grass', 'desert', 'winter', 'graveyard', 'fire', 'void'],
  },
  rain: {
    id: 'rain',
    name: t('weather.rain.name'),
    desc: t('weather.rain.desc'),
    particle: 'icon_weather_rain',
    tint: '#4a6b8a',
    mods: [
      { stat: 'cropYield', op: 'mul', value: 1.2 },
      { stat: 'fishSpeed', op: 'mul', value: 1.15 },
    ],
    durationTicks: LONG,
    weight: 30,
    biomes: ['grass', 'graveyard'],
    ambience: 'amb_rain',
  },
  storm: {
    id: 'storm',
    name: t('weather.storm.name'),
    desc: t('weather.storm.desc'),
    particle: 'icon_weather_storm',
    tint: '#2f3f5c',
    mods: [
      { stat: 'moveSpeed', op: 'mul', value: 0.9 },
      { stat: 'gemChance', op: 'mul', value: 1.25 },
    ],
    durationTicks: SHORT,
    weight: 12,
    biomes: ['grass', 'desert', 'winter', 'graveyard'],
    ambience: 'amb_storm',
  },
  snow: {
    id: 'snow',
    name: t('weather.snow.name'),
    desc: t('weather.snow.desc'),
    particle: 'icon_weather_snow',
    tint: '#b8d8ea',
    mods: [
      { stat: 'moveSpeed', op: 'mul', value: 0.92 },
      { stat: 'gatherYield', op: 'mul', value: 1.1 },
    ],
    durationTicks: LONG,
    weight: 40,
    biomes: ['winter'],
    ambience: 'amb_snow',
  },
  ashfall: {
    id: 'ashfall',
    name: t('weather.ashfall.name'),
    desc: t('weather.ashfall.desc'),
    particle: 'icon_weather_ashfall',
    tint: '#6a4030',
    mods: [
      { stat: 'healthRegen', op: 'mul', value: 0.5 },
      { stat: 'oreYield', op: 'mul', value: 1.25 },
    ],
    durationTicks: LONG,
    weight: 35,
    biomes: ['fire'],
    ambience: 'amb_ashfall',
  },
  voidstorm: {
    id: 'voidstorm',
    name: t('weather.voidstorm.name'),
    desc: t('weather.voidstorm.desc'),
    particle: 'icon_weather_voidstorm',
    tint: '#3a2560',
    mods: [
      { stat: 'attackDamage', op: 'mul', value: 1.2 },
      { stat: 'damageReduction', op: 'add', value: -0.1 },
      { stat: 'xpGain', op: 'mul', value: 1.3 },
    ],
    durationTicks: SHORT,
    weight: 60,
    biomes: ['void'],
    ambience: 'amb_voidstorm',
  },
};

/** Biomes that occupy a parcel on the 7x7 grid. The Void does not. */
export const GRID_BIOME_IDS: readonly BiomeId[] = ['grass', 'desert', 'winter', 'graveyard', 'fire'];
