/**
 * World, structure and enemy ids. FROZEN after Wave 0.
 */

export type BiomeId = 'grass' | 'desert' | 'winter' | 'graveyard' | 'fire' | 'void';

/** Fixed positions. Void is reached by portal and is not on the grid. */
export const BIOME_IDS = ['grass', 'desert', 'winter', 'graveyard', 'fire', 'void'] as const satisfies readonly BiomeId[];

export const LAND_GRID_SIZE = 7;
/** 7x7 = 49 parcels. */
export const LAND_COUNT = LAND_GRID_SIZE * LAND_GRID_SIZE;
/** Each parcel is 12x12 game tiles. */
export const LAND_TILE_SPAN = 12;
export const TILE_SIZE = 16;
/** Row-major centre of the grid (3,3) = index 24. Free at game start. */
export const STARTING_LAND = 24;

// ---------------------------------------------------------------------------
// Structures
// ---------------------------------------------------------------------------

/** Crafting stations. Each opens its own modal. */
export type ProductionStructureId =
  | 'furnace'
  | 'forge'
  | 'windmill'
  | 'sewing_station'
  | 'inscription_table'
  | 'cauldron'
  | 'sigil_maker'
  | 'factory'
  | 'spirit_forge';

/** The genre core: structures that produce without the player present. */
export type AutomationStructureId =
  | 'mining_rod'
  | 'fish_trap'
  | 'offshore_drill'
  | 'quarry'
  | 'droid'
  | 'ballista';

export type EconomyStructureId = 'market' | 'bank' | 'slot_machine' | 'vault';

export type UtilityStructureId =
  | 'lighthouse'
  | 'power_plant'
  | 'brazier'
  | 'torch'
  | 'sprinkler'
  | 'spike_trap'
  | 'fence'
  | 'bridge'
  | 'landfill'
  | 'flag';

export type SpecialStructureId = 'shrine' | 'portal' | 'museum' | 'storage_chest' | 'bed' | 'plot';

export type StructureId =
  | ProductionStructureId
  | AutomationStructureId
  | EconomyStructureId
  | UtilityStructureId
  | SpecialStructureId;

export const STRUCTURE_IDS = [
  'furnace', 'forge', 'windmill', 'sewing_station', 'inscription_table',
  'cauldron', 'sigil_maker', 'factory', 'spirit_forge',
  'mining_rod', 'fish_trap', 'offshore_drill', 'quarry', 'droid', 'ballista',
  'market', 'bank', 'slot_machine', 'vault',
  'lighthouse', 'power_plant', 'brazier', 'torch', 'sprinkler',
  'spike_trap', 'fence', 'bridge', 'landfill', 'flag',
  'shrine', 'portal', 'museum', 'storage_chest', 'bed', 'plot',
] as const satisfies readonly StructureId[];

/** Structures that open a crafting modal when interacted with. */
export const CRAFTING_STATIONS = [
  'furnace', 'forge', 'windmill', 'sewing_station', 'inscription_table',
  'cauldron', 'sigil_maker', 'factory', 'spirit_forge',
] as const satisfies readonly ProductionStructureId[];

/**
 * A recipe's station. `hand` means craftable from the inventory with no
 * structure — the bootstrap set that makes a fresh world playable.
 */
export type CraftStation = ProductionStructureId | 'hand';

// ---------------------------------------------------------------------------
// Resource nodes — the harvestable things standing in the world
// ---------------------------------------------------------------------------

export type NodeId =
  | 'tree'
  | 'pine_tree'
  | 'dead_tree'
  | 'palm_tree'
  | 'rock'
  | 'iron_rock'
  | 'gold_rock'
  | 'mithril_rock'
  | 'coal_rock'
  | 'crystal_rock'
  | 'obsidian_rock'
  | 'void_rock'
  | 'bush'
  | 'flower_patch'
  | 'fiber_plant'
  | 'cactus'
  | 'pepper_plant'
  | 'lavender_patch'
  | 'nightshade_patch'
  | 'cinderbloom_patch'
  | 'void_rose_patch'
  | 'dig_spot'
  | 'fishing_spot'
  | 'uranium_vein';

export const NODE_IDS = [
  'tree', 'pine_tree', 'dead_tree', 'palm_tree',
  'rock', 'iron_rock', 'gold_rock', 'mithril_rock', 'coal_rock',
  'crystal_rock', 'obsidian_rock', 'void_rock',
  'bush', 'flower_patch', 'fiber_plant', 'cactus', 'pepper_plant',
  'lavender_patch', 'nightshade_patch', 'cinderbloom_patch', 'void_rose_patch',
  'dig_spot', 'fishing_spot', 'uranium_vein',
] as const satisfies readonly NodeId[];

// ---------------------------------------------------------------------------
// Enemies
// ---------------------------------------------------------------------------

export type RegularEnemyId =
  | 'slime'
  | 'larva'
  | 'wild_boar'
  | 'undead_boar'
  | 'sand_snake'
  | 'scorpion'
  | 'ice_bat'
  | 'frost_slime'
  | 'skeleton'
  | 'skeleton_archer'
  | 'ghost'
  | 'demon'
  | 'flaming_skull'
  | 'fire_elemental'
  | 'watcher'
  | 'void_spirit';

/** 4 dungeon bosses + 2 summoned by sigil. */
export type BossId =
  | 'thunder_elemental'
  | 'greater_ice_wizard'
  | 'great_demon'
  | 'void_sovereign'
  | 'slime_king'
  | 'skeleton_king';

export type EnemyId = RegularEnemyId | BossId;

export const REGULAR_ENEMY_IDS = [
  'slime', 'larva', 'wild_boar', 'undead_boar', 'sand_snake', 'scorpion',
  'ice_bat', 'frost_slime', 'skeleton', 'skeleton_archer', 'ghost',
  'demon', 'flaming_skull', 'fire_elemental', 'watcher', 'void_spirit',
] as const satisfies readonly RegularEnemyId[];

export const BOSS_IDS = [
  'thunder_elemental', 'greater_ice_wizard', 'great_demon',
  'void_sovereign', 'slime_king', 'skeleton_king',
] as const satisfies readonly BossId[];

export const ENEMY_IDS = [...REGULAR_ENEMY_IDS, ...BOSS_IDS] as const satisfies readonly EnemyId[];

// ---------------------------------------------------------------------------
// Dungeons
// ---------------------------------------------------------------------------

export type DungeonId = 'ancient_tomb' | 'crystal_cave' | 'skull_maze' | 'fire_temple';

export const DUNGEON_IDS = [
  'ancient_tomb', 'crystal_cave', 'skull_maze', 'fire_temple',
] as const satisfies readonly DungeonId[];

export type WeatherId = 'clear' | 'rain' | 'storm' | 'snow' | 'ashfall' | 'voidstorm';

export const WEATHER_IDS = [
  'clear', 'rain', 'storm', 'snow', 'ashfall', 'voidstorm',
] as const satisfies readonly WeatherId[];
