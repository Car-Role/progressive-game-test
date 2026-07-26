/**
 * Initial state construction. FROZEN after Wave 0.
 *
 * Only the *shape* is built here — terrain, resource nodes and points of
 * interest are generated separately by `src/world/worldgen.ts` from the seed.
 * Keeping them apart matters: worldgen is deterministic and re-runnable from a
 * seed alone, so it never needs to be saved or synced, while this file produces
 * the mutable shell that does.
 */

import { asLandIndex, asPlayerId, asPlayerNum, asTick, type PlayerId, type PlayerNum } from '../core/types';
import { Rng } from '../core/Rng';
import type { GameState, PersistentState, RuntimeState } from './GameState';
import type { LandState, WorldState } from './WorldState';
import type { PlayerState } from './PlayerState';
import {
  BUNDLE_IDS,
  DUNGEON_IDS,
  LAND_COUNT,
  LAND_GRID_SIZE,
  LAND_TILE_SPAN,
  PUZZLE_IDS,
  STARTING_LAND,
  STAT_COUNTER_IDS,
  TILE_SIZE,
  type BiomeId,
  type BundleId,
  type DungeonId,
  type ItemId,
  type PuzzleId,
  type StatCounterId,
} from '../data/ids';

/** Base inventory before any backpack. Deliberately tight, so the first
 *  backpack upgrade is felt. */
export const BASE_INVENTORY_SLOTS = 16;
export const HOTBAR_SLOTS = 8;
export const BASE_MAX_HEALTH = 100;
export const BASE_MAX_ENERGY = 100;

/**
 * Biome layout on the 7x7 grid.
 *
 * Fixed rather than randomised, so that a player's mental map of "desert is
 * east" transfers between worlds and so co-op players can give directions. The
 * centre 3x3 is grass; each cardinal edge band is one biome. Void is not on the
 * grid — it is reached by portal.
 */
export function biomeForLand(index: number): BiomeId {
  const col = index % LAND_GRID_SIZE;
  const row = Math.floor(index / LAND_GRID_SIZE);
  const dc = col - 3;
  const dr = row - 3;
  if (Math.abs(dc) <= 1 && Math.abs(dr) <= 1) return 'grass';
  // Whichever axis we are further out along decides the biome; ties favour the
  // vertical so the corners split cleanly and no land is ambiguous.
  if (Math.abs(dr) >= Math.abs(dc)) return dr < 0 ? 'winter' : 'fire';
  return dc < 0 ? 'graveyard' : 'desert';
}

function createLands(): LandState[] {
  const lands: LandState[] = [];
  for (let i = 0; i < LAND_COUNT; i++) {
    lands.push({
      biome: biomeForLand(i),
      owned: i === STARTING_LAND,
      filled: [],
      bridged: [],
    });
  }
  return lands;
}

/** World-pixel centre of a land parcel. Spawn point and respawn point. */
export function landCenter(index: number): { x: number; y: number } {
  const col = index % LAND_GRID_SIZE;
  const row = Math.floor(index / LAND_GRID_SIZE);
  const span = LAND_TILE_SPAN * TILE_SIZE;
  return { x: col * span + span / 2, y: row * span + span / 2 };
}

function emptyStats(): Record<StatCounterId, number> {
  const stats = {} as Record<StatCounterId, number>;
  for (const k of STAT_COUNTER_IDS) stats[k] = 0;
  return stats;
}

function emptyPuzzles(): Record<PuzzleId, { solved: boolean; progress: number[]; claimed: boolean }> {
  const out = {} as Record<PuzzleId, { solved: boolean; progress: number[]; claimed: boolean }>;
  for (const id of PUZZLE_IDS) out[id] = { solved: false, progress: [], claimed: false };
  return out;
}

function emptyDungeons(rng: Rng): Record<DungeonId, { cleared: boolean; seed: number; bossDefeated: boolean }> {
  const out = {} as Record<DungeonId, { cleared: boolean; seed: number; bossDefeated: boolean }>;
  // Each dungeon's layout seed is drawn once from the world RNG, so a dungeon
  // regenerates identically on every visit and on every peer without being saved.
  for (const id of DUNGEON_IDS) out[id] = { cleared: false, seed: rng.next(), bossDefeated: false };
  return out;
}

function emptyMuseum(): Record<BundleId, ItemId[]> {
  const out = {} as Record<BundleId, ItemId[]>;
  for (const id of BUNDLE_IDS) out[id] = [];
  return out;
}

export function createWorld(seed: number): WorldState {
  const rng = new Rng(seed);
  // Fork the dungeon-seed stream so that adding or removing a later
  // `rng.next()` call during development cannot shift dungeon layouts.
  const dungeonRng = rng.fork('dungeons');
  return {
    version: 1,
    seed,
    tick: asTick(0),
    rng: rng.serialize(),
    lands: createLands(),
    resources: {},
    structures: {},
    enemies: {},
    drops: {},
    projectiles: {},
    crops: {},
    puzzles: emptyPuzzles(),
    dungeons: emptyDungeons(dungeonRng),
    museum: emptyMuseum(),
    museumClaimed: [],
    shrines: {},
    market: { stock: {}, restockAt: asTick(0) },
    void: { active: false, round: 0, roundEndsAt: asTick(0), bestRound: 0, enemiesRemaining: 0 },
    // Start mid-morning rather than at dawn: a new player should not spend
    // their first minutes in the dark.
    timeOfDay: 0.25,
    dayCount: 1,
    weather: 'clear',
    weatherUntil: asTick(0),
    summonedBosses: [],
    entityCounters: {},
    paused: false,
  };
}

export interface CreatePlayerOpts {
  id: PlayerId;
  num: PlayerNum;
  name: string;
  avatar?: number;
  /** Carried across New Game+. */
  prestige?: number;
}

export function createPlayer(opts: CreatePlayerOpts): PlayerState {
  const spawn = landCenter(STARTING_LAND);
  return {
    id: opts.id,
    num: opts.num,
    name: opts.name,
    avatar: opts.avatar ?? 0,
    x: spawn.x,
    y: spawn.y,
    facing: 'down',
    land: asLandIndex(STARTING_LAND),
    health: BASE_MAX_HEALTH,
    maxHealthBase: BASE_MAX_HEALTH,
    energy: BASE_MAX_ENERGY,
    maxEnergyBase: BASE_MAX_ENERGY,
    level: 1,
    xp: 0,
    // Level 1 grants no point; the first point arrives at level 2, so that
    // 65 levels yield exactly 64 points for 64 skills.
    skillPoints: 0,
    skills: [],
    feats: [],
    prestige: opts.prestige ?? 0,
    inventory: new Array<null>(BASE_INVENTORY_SLOTS).fill(null),
    hotbar: new Array<null>(HOTBAR_SLOTS).fill(null),
    // Starting kit. The game must be playable in its first ten seconds, so the
    // basic pickaxe and sword are equipped rather than sitting in a chest.
    gear: { pickaxe: 'pickaxe_basic', axe: 'axe_basic', weapon: 'sword_basic' },
    coins: 0,
    banked: 0,
    buffs: [],
    cooldowns: {},
    usingStructure: null,
    quests: {},
    stats: emptyStats(),
    archaeologyAttempts: {},
    connected: true,
    lastSeenAt: asTick(0),
  };
}

export function createPersistent(seed: number, hostName = 'Player 1'): PersistentState {
  const id = asPlayerId('p1');
  const players: Record<string, PlayerState> = {
    [id]: createPlayer({ id, num: asPlayerNum(1), name: hostName }),
  };
  return { world: createWorld(seed), players };
}

export function createRuntime(over: Partial<RuntimeState> = {}): RuntimeState {
  return {
    localId: asPlayerId('p1'),
    localNum: asPlayerNum(1),
    isHost: true,
    room: '',
    epoch: 0,
    latency: {},
    lastSnapshotAt: 0,
    inputCaptured: false,
    reconnecting: false,
    ...over,
  };
}

/** A complete, playable single-player state. Used by tests and by New Game. */
export function createGameState(seed: number, opts: { room?: string; name?: string } = {}): GameState {
  const persistent = createPersistent(seed, opts.name ?? 'Player 1');
  return {
    ...persistent,
    runtime: createRuntime({ room: opts.room ?? '' }),
  };
}
