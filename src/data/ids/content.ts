/**
 * Puzzle, quest, NPC, museum and feat ids. FROZEN after Wave 0.
 *
 * All 19 puzzles are listed even though the verifier engine treats them
 * uniformly — the point of naming them here is that a puzzle costs exactly one
 * data entry, with zero bespoke classes behind it.
 */

export type GrassPuzzleId = 'rainbow_pond' | 'four_pillars';

export type DesertPuzzleId =
  | 'ancient_galaxy'
  | 'eye_statue'
  | 'moon_sword_obelisk'
  | 'single_battery'
  | 'where_flowers_dont_live';

export type GraveyardPuzzleId =
  | 'colored_pedestals'
  | 'dark_bells'
  | 'proximity_spikes'
  | 'skull_braziers'
  | 'skull_galaxy';

export type WinterPuzzleId = 'frozen_chest' | 'frozen_galaxy' | 'stone_princess';

export type FirePuzzleId = 'coded_switches' | 'fire_chests' | 'fire_galaxy' | 'lights_out';

export type PuzzleId =
  | GrassPuzzleId
  | DesertPuzzleId
  | GraveyardPuzzleId
  | WinterPuzzleId
  | FirePuzzleId;

export const PUZZLE_IDS = [
  'rainbow_pond', 'four_pillars',
  'ancient_galaxy', 'eye_statue', 'moon_sword_obelisk', 'single_battery', 'where_flowers_dont_live',
  'colored_pedestals', 'dark_bells', 'proximity_spikes', 'skull_braziers', 'skull_galaxy',
  'frozen_chest', 'frozen_galaxy', 'stone_princess',
  'coded_switches', 'fire_chests', 'fire_galaxy', 'lights_out',
] as const satisfies readonly PuzzleId[];

/** The four Galaxy puzzles award the Galaxy Seal between them. */
export const GALAXY_PUZZLE_IDS = [
  'ancient_galaxy', 'skull_galaxy', 'frozen_galaxy', 'fire_galaxy',
] as const satisfies readonly PuzzleId[];

// ---------------------------------------------------------------------------
// NPCs and quests
// ---------------------------------------------------------------------------

export type NpcId =
  | 'old_man'
  | 'druid'
  | 'fairy'
  | 'archaeologist'
  | 'desert_nomad'
  | 'ice_maiden'
  | 'snowman'
  | 'gravedigger'
  | 'fire_priest'
  | 'secret_merchant'
  | 'museum_curator';

export const NPC_IDS = [
  'old_man', 'druid', 'fairy', 'archaeologist', 'desert_nomad', 'ice_maiden',
  'snowman', 'gravedigger', 'fire_priest', 'secret_merchant', 'museum_curator',
] as const satisfies readonly NpcId[];

export type QuestId =
  | 'golden_egg_hunt'
  | 'druids_fiber'
  | 'fairy_flowers'
  | 'sands_of_time'
  | 'nomads_water'
  | 'frozen_heart'
  | 'snowmans_nose'
  | 'restless_dead'
  | 'eternal_flame'
  | 'curators_request';

export const QUEST_IDS = [
  'golden_egg_hunt', 'druids_fiber', 'fairy_flowers', 'sands_of_time', 'nomads_water',
  'frozen_heart', 'snowmans_nose', 'restless_dead', 'eternal_flame', 'curators_request',
] as const satisfies readonly QuestId[];

// ---------------------------------------------------------------------------
// Museum
// ---------------------------------------------------------------------------

export type BundleId =
  | 'bundle_foraging'
  | 'bundle_mining'
  | 'bundle_farming'
  | 'bundle_building'
  | 'bundle_cooking'
  | 'bundle_alchemy'
  | 'bundle_trapping'
  | 'bundle_archaeology';

export const BUNDLE_IDS = [
  'bundle_foraging', 'bundle_mining', 'bundle_farming', 'bundle_building',
  'bundle_cooking', 'bundle_alchemy', 'bundle_trapping', 'bundle_archaeology',
] as const satisfies readonly BundleId[];

// ---------------------------------------------------------------------------
// Feats — endgame goals with tangible rewards, not just a number going up
// ---------------------------------------------------------------------------

export type FeatId =
  | 'feat_first_blood'
  | 'feat_landowner'
  | 'feat_continental'
  | 'feat_bank_empire'
  | 'feat_nuclear_master'
  | 'feat_void_master'
  | 'feat_museum_complete'
  | 'feat_puzzle_solver'
  | 'feat_dungeon_delver'
  | 'feat_master_craftsman'
  | 'feat_full_tree'
  | 'feat_prestige';

export const FEAT_IDS = [
  'feat_first_blood', 'feat_landowner', 'feat_continental', 'feat_bank_empire',
  'feat_nuclear_master', 'feat_void_master', 'feat_museum_complete', 'feat_puzzle_solver',
  'feat_dungeon_delver', 'feat_master_craftsman', 'feat_full_tree', 'feat_prestige',
] as const satisfies readonly FeatId[];

/**
 * Counters tracked on every player.
 *
 * This list is deliberately generous: a quest objective of kind `stat` can
 * target any counter here, so every counter is a free content hook and adding
 * a new objective needs no new tracking code.
 */
export type StatCounterId =
  | 'nodesHarvested'
  | 'treesChopped'
  | 'rocksMined'
  | 'fishCaught'
  | 'cropsHarvested'
  | 'digsPerformed'
  | 'itemsCrafted'
  | 'structuresBuilt'
  | 'structuresDemolished'
  | 'enemiesKilled'
  | 'bossesKilled'
  | 'deaths'
  | 'landsBought'
  | 'coinsEarned'
  | 'coinsSpent'
  | 'itemsSold'
  | 'itemsDonated'
  | 'puzzlesSolved'
  | 'dungeonsCleared'
  | 'skillsUnlocked'
  | 'potionsDrunk'
  | 'scrollsUsed'
  | 'voidRoundsCleared'
  | 'stepsTaken'
  | 'prestigeCount';

export const STAT_COUNTER_IDS = [
  'nodesHarvested', 'treesChopped', 'rocksMined', 'fishCaught', 'cropsHarvested',
  'digsPerformed', 'itemsCrafted', 'structuresBuilt', 'structuresDemolished',
  'enemiesKilled', 'bossesKilled', 'deaths', 'landsBought', 'coinsEarned',
  'coinsSpent', 'itemsSold', 'itemsDonated', 'puzzlesSolved', 'dungeonsCleared',
  'skillsUnlocked', 'potionsDrunk', 'scrollsUsed', 'voidRoundsCleared',
  'stepsTaken', 'prestigeCount',
] as const satisfies readonly StatCounterId[];
