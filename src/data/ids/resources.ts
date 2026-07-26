/**
 * Resource and material ids. FROZEN after Wave 0.
 *
 * Why these are named up front, before any definition exists: every data table
 * is typed `Record<ResourceId, ResourceDef>`, so TypeScript demands
 * exhaustiveness. That single trick gives us three guarantees for free —
 * no dangling reference, no forgotten entry, and no unread data — and it lets
 * fourteen agents author disjoint tables concurrently without coordinating.
 */

/** Tier 0-1: available on the starting land with basic tools. */
export type BasicResourceId = 'wood' | 'stone' | 'fiber' | 'berries' | 'clay' | 'sand' | 'flowers';

/** Ores, in ascending smelt order. */
export type OreId = 'coal' | 'copper_ore' | 'iron_ore' | 'silver_ore' | 'gold_ore' | 'mithril_ore';

/** The four gems. Random rock drops; rates vary by biome, boosted by Prospecting. */
export type GemId = 'ruby' | 'emerald' | 'topaz' | 'amethyst';

/** Enemy drops. */
export type DropResourceId = 'jelly' | 'bone' | 'demon_horn' | 'ectoplasm' | 'void_shard';

/** Grown from seeds on tilled soil. */
export type CropId = 'beet' | 'wheat' | 'cotton' | 'pumpkin' | 'nightshade';

/** Biome-gated foraged resources. */
export type BiomeResourceId =
  | 'cactus_fruit'
  | 'hot_pepper'
  | 'crystal'
  | 'lavender'
  | 'cinderbloom'
  | 'voidstone'
  | 'void_rose'
  | 'uranium'
  | 'onyx_relic';

/** Caught with a rod or a fish trap. */
export type FishId = 'fish' | 'squid' | 'jellyfish';

/**
 * Crafted intermediates, roughly in dependency order. The endgame capstones
 * (nuclear / void / cosmic) are kept even in a reduced-scope build because they
 * are the recognizable progression landmarks.
 */
export type MaterialId =
  | 'brick'
  | 'glass'
  | 'copper_bar'
  | 'iron_bar'
  | 'silver_bar'
  | 'gold_bar'
  | 'steel_bar'
  | 'mithril_bar'
  | 'thread'
  | 'cloth'
  | 'leather'
  | 'paper'
  | 'plank'
  | 'royal_steel'
  | 'royal_cloth'
  | 'electronics'
  | 'plastic'
  | 'fiberglass'
  | 'nuclear_machinery'
  | 'nuclear_fuel_cell'
  | 'void_steel'
  | 'cosmic_steel'
  | 'spirit_orb';

/** Seeds are items, not crops. Sown with a shovel on tilled soil. */
export type SeedId = 'beet_seed' | 'wheat_seed' | 'cotton_seed' | 'pumpkin_seed' | 'nightshade_seed';

export type ResourceId =
  | BasicResourceId
  | OreId
  | GemId
  | DropResourceId
  | CropId
  | BiomeResourceId
  | FishId
  | MaterialId
  | SeedId;

/** Cooked and prepared food. Restores health/energy; some grant buffs. */
export type FoodId =
  | 'cooked_meat'
  | 'raw_meat'
  | 'bread'
  | 'cooked_fish'
  | 'berry_pie'
  | 'pumpkin_soup'
  | 'sugar'
  | 'cheese'
  | 'honey'
  | 'fortune_cookie';

/** Brewed at the Cauldron. */
export type PotionId =
  | 'healing_potion'
  | 'energy_potion'
  | 'wisdom_draught'
  | 'liquid_luck'
  | 'mandragora'
  | 'thunderstrike'
  | 'greedy_mixture'
  | 'dragon_philtre'
  | 'bloodfury_cocktail';

/** Written at the Inscription Table. Single-use world effects. */
export type ScrollId =
  | 'sage_scroll'
  | 'builder_scroll'
  | 'druid_scroll'
  | 'wizard_scroll'
  | 'miner_scroll'
  | 'demon_scroll'
  | 'star_scroll';

/** Crafted at the Sigil Maker to summon an optional boss. */
export type SigilId = 'slime_sigil' | 'skull_sigil';

export type ConsumableId = FoodId | PotionId | ScrollId;

/** Quest/puzzle keys and dungeon rewards. Not craftable, not sellable. */
export type KeyItemId =
  | 'gold_key'
  | 'silver_key'
  | 'ancient_seal'
  | 'frozen_seal'
  | 'fire_seal'
  | 'skull_seal'
  | 'galaxy_seal'
  | 'museum_seal'
  | 'heart_container'
  | 'legendary_gem'
  | 'golden_egg'
  | 'holy_relic';

/** Donated to the museum. Acquired via dig spots and fishing, with a pity floor. */
export type ArchaeologyItemId =
  | 'fossil'
  | 'sphinx'
  | 'frozen_relic'
  | 'dino_egg'
  | 'kapala'
  | 'anchor'
  | 'skeleton_fish'
  | 'sunken_ankh'
  | 'lava_eel'
  | 'krakens_eye';

export const RESOURCE_IDS = [
  'wood', 'stone', 'fiber', 'berries', 'clay', 'sand', 'flowers',
  'coal', 'copper_ore', 'iron_ore', 'silver_ore', 'gold_ore', 'mithril_ore',
  'ruby', 'emerald', 'topaz', 'amethyst',
  'jelly', 'bone', 'demon_horn', 'ectoplasm', 'void_shard',
  'beet', 'wheat', 'cotton', 'pumpkin', 'nightshade',
  'cactus_fruit', 'hot_pepper', 'crystal', 'lavender', 'cinderbloom',
  'voidstone', 'void_rose', 'uranium', 'onyx_relic',
  'fish', 'squid', 'jellyfish',
  'brick', 'glass', 'copper_bar', 'iron_bar', 'silver_bar', 'gold_bar',
  'steel_bar', 'mithril_bar', 'thread', 'cloth', 'leather', 'paper', 'plank',
  'royal_steel', 'royal_cloth', 'electronics', 'plastic', 'fiberglass',
  'nuclear_machinery', 'nuclear_fuel_cell', 'void_steel', 'cosmic_steel', 'spirit_orb',
  'beet_seed', 'wheat_seed', 'cotton_seed', 'pumpkin_seed', 'nightshade_seed',
] as const satisfies readonly ResourceId[];

export const GEM_IDS = ['ruby', 'emerald', 'topaz', 'amethyst'] as const satisfies readonly GemId[];

export const CONSUMABLE_IDS = [
  'cooked_meat', 'raw_meat', 'bread', 'cooked_fish', 'berry_pie', 'pumpkin_soup',
  'sugar', 'cheese', 'honey', 'fortune_cookie',
  'healing_potion', 'energy_potion', 'wisdom_draught', 'liquid_luck', 'mandragora',
  'thunderstrike', 'greedy_mixture', 'dragon_philtre', 'bloodfury_cocktail',
  'sage_scroll', 'builder_scroll', 'druid_scroll', 'wizard_scroll', 'miner_scroll',
  'demon_scroll', 'star_scroll',
] as const satisfies readonly ConsumableId[];

export const ARCHAEOLOGY_ITEM_IDS = [
  'fossil', 'sphinx', 'frozen_relic', 'dino_egg', 'kapala',
  'anchor', 'skeleton_fish', 'sunken_ankh', 'lava_eel', 'krakens_eye',
] as const satisfies readonly ArchaeologyItemId[];
