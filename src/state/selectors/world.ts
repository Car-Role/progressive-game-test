/**
 * World-facing selectors. Pure functions of GameState.
 *
 * These back the minimap, the land-purchase flow, the build placement preview
 * and the interest-management queries. Several are called per frame over
 * hundreds of entities, so they avoid allocating where a caller can supply a
 * predicate instead.
 */

import type { GameState } from '../GameState';
import type { EnemyEntity, ResourceNodeEntity, StructureEntity } from '../WorldState';
import type { BiomeId, BundleId, DungeonId, PuzzleId, StructureId } from '../../data/ids';
import {
  LAND_COUNT,
  LAND_GRID_SIZE,
  LAND_TILE_SPAN,
  STARTING_LAND,
  TILE_SIZE,
} from '../../data/ids';
import { BALANCE } from '../../data/balance';
import type { LandIndex } from '../../core/types';
import { asLandIndex } from '../../core/types';

// ---------------------------------------------------------------------------
// Time of day
// ---------------------------------------------------------------------------

/**
 * The single source of truth for whether it is night.
 *
 * Lighting, NPC schedules, spawn tables and at least two puzzles all need this
 * answer, and they must agree — a Moon Sword Obelisk that refuses input while
 * the screen is visibly dark is indistinguishable from a broken puzzle. So every
 * caller routes through here rather than comparing `timeOfDay` itself.
 */
export function isNight(s: GameState): boolean {
  const nightStart = 1 - BALANCE.world.nightFraction;
  return s.world.timeOfDay >= nightStart;
}

export const isDay = (s: GameState): boolean => !isNight(s);

/** 0 at midnight-dark, 1 at full daylight. Drives the lighting overlay. */
export function daylight(s: GameState): number {
  const t = s.world.timeOfDay;
  const nightStart = 1 - BALANCE.world.nightFraction;
  if (t < nightStart) {
    // Ease in over the first and last tenth of the day so dawn and dusk read as
    // transitions rather than a switch being flipped.
    const dayFrac = t / nightStart;
    if (dayFrac < 0.12) return dayFrac / 0.12;
    if (dayFrac > 0.88) return (1 - dayFrac) / 0.12;
    return 1;
  }
  return 0;
}

export const clockLabel = (s: GameState): string => {
  const totalMinutes = Math.floor(s.world.timeOfDay * 24 * 60);
  const hh = String(Math.floor(totalMinutes / 60)).padStart(2, '0');
  const mm = String(totalMinutes % 60).padStart(2, '0');
  return `${hh}:${mm}`;
};

// ---------------------------------------------------------------------------
// Land
// ---------------------------------------------------------------------------

export const isOwned = (s: GameState, land: number): boolean => s.world.lands[land]?.owned === true;

export const biomeOf = (s: GameState, land: number): BiomeId | undefined => s.world.lands[land]?.biome;

export function ownedCount(s: GameState): number {
  let n = 0;
  for (const l of s.world.lands) {
    if (l.owned) n++;
  }
  return n;
}

export function ownedCountInBiome(s: GameState, biome: BiomeId): number {
  let n = 0;
  for (const l of s.world.lands) {
    if (l.owned && l.biome === biome) n++;
  }
  return n;
}

/** Orthogonal neighbours that exist on the grid. */
export function neighbours(land: number): LandIndex[] {
  const col = land % LAND_GRID_SIZE;
  const row = Math.floor(land / LAND_GRID_SIZE);
  const out: LandIndex[] = [];
  if (row > 0) out.push(asLandIndex(land - LAND_GRID_SIZE));
  if (row < LAND_GRID_SIZE - 1) out.push(asLandIndex(land + LAND_GRID_SIZE));
  if (col > 0) out.push(asLandIndex(land - 1));
  if (col < LAND_GRID_SIZE - 1) out.push(asLandIndex(land + 1));
  return out;
}

/**
 * A land is purchasable only if it touches one you already own.
 *
 * Adjacency gating is what makes expansion a route rather than a shopping list,
 * and it is validated on the host — a client cannot buy its way across the map.
 */
export const isPurchasable = (s: GameState, land: number): boolean =>
  !isOwned(s, land) && land >= 0 && land < LAND_COUNT && neighbours(land).some((n) => isOwned(s, n));

export function purchasableLands(s: GameState): LandIndex[] {
  const out: LandIndex[] = [];
  for (let i = 0; i < LAND_COUNT; i++) {
    if (isPurchasable(s, i)) out.push(asLandIndex(i));
  }
  return out;
}

/**
 * Price of the next parcel in a biome.
 *
 * Soft-capped: after `linearAfter` purchases the curve goes linear. Unbounded
 * exponential land cost is the specific mechanism by which the original's late
 * game became a grind, so the cap is deliberate.
 */
export function landCost(s: GameState, land: number, base: number, growth: number, hardMode = false): number {
  const biome = biomeOf(s, land);
  if (biome === undefined) return Number.POSITIVE_INFINITY;
  const owned = ownedCountInBiome(s, biome);
  const { linearAfter, hardModeMultiplier } = BALANCE.land;
  let cost: number;
  if (owned <= linearAfter) {
    cost = base * Math.pow(growth, owned);
  } else {
    const atCap = base * Math.pow(growth, linearAfter);
    const slope = atCap * (growth - 1);
    cost = atCap + slope * (owned - linearAfter);
  }
  if (hardMode) cost *= hardModeMultiplier;
  return Math.round(cost);
}

/** Minimap cell view. One allocation per minimap repaint, not per frame. */
export interface MinimapCell {
  land: LandIndex;
  biome: BiomeId;
  owned: boolean;
  purchasable: boolean;
  isStart: boolean;
  hasPlayers: boolean;
  structureCount: number;
  poiKinds: string[];
}

export function minimap(s: GameState): MinimapCell[] {
  const structuresPer = new Array<number>(LAND_COUNT).fill(0);
  for (const st of Object.values(s.world.structures)) structuresPer[st.land] = (structuresPer[st.land] ?? 0) + 1;
  const playersPer = new Set<number>();
  for (const p of Object.values(s.players)) {
    if (p.connected) playersPer.add(p.land);
  }
  const cells: MinimapCell[] = [];
  for (let i = 0; i < LAND_COUNT; i++) {
    const l = s.world.lands[i];
    if (l === undefined) continue;
    cells.push({
      land: asLandIndex(i),
      biome: l.biome,
      owned: l.owned,
      purchasable: isPurchasable(s, i),
      isStart: i === STARTING_LAND,
      hasPlayers: playersPer.has(i),
      structureCount: structuresPer[i] ?? 0,
      poiKinds: [],
    });
  }
  return cells;
}

// ---------------------------------------------------------------------------
// Entity queries
// ---------------------------------------------------------------------------

/**
 * Nodes on a land parcel.
 *
 * Interest management and the harvest-highlight both need "what is near me",
 * and land is the natural granularity: it is exactly the unit the network syncs
 * and exactly the unit the camera shows.
 */
export function nodesOnLand(s: GameState, land: number): ResourceNodeEntity[] {
  return Object.values(s.world.resources).filter((n) => n.land === land);
}

export function structuresOnLand(s: GameState, land: number): StructureEntity[] {
  return Object.values(s.world.structures).filter((st) => st.land === land);
}

export function enemiesOnLand(s: GameState, land: number): EnemyEntity[] {
  return Object.values(s.world.enemies).filter((e) => e.land === land);
}

export function countStructures(s: GameState, def: StructureId): number {
  let n = 0;
  for (const st of Object.values(s.world.structures)) {
    if (st.def === def) n++;
  }
  return n;
}

/** Structures with output waiting, so the HUD can nudge the player. */
export function structuresWithOutput(s: GameState): StructureEntity[] {
  return Object.values(s.world.structures).filter((st) => Object.keys(st.buffer).length > 0);
}

/** Is a tile water, accounting for landfill? */
export function isWater(s: GameState, land: number, localTile: number, water: readonly number[]): boolean {
  const l = s.world.lands[land];
  if (l === undefined) return false;
  if (l.filled.includes(localTile) || l.bridged.includes(localTile)) return false;
  return water.includes(localTile);
}

/** World-pixel bounds of a land parcel, for the camera and for culling. */
export function landBounds(land: number): { x: number; y: number; w: number; h: number } {
  const span = LAND_TILE_SPAN * TILE_SIZE;
  return {
    x: (land % LAND_GRID_SIZE) * span,
    y: Math.floor(land / LAND_GRID_SIZE) * span,
    w: span,
    h: span,
  };
}

// ---------------------------------------------------------------------------
// Content progress
// ---------------------------------------------------------------------------

export const isPuzzleSolved = (s: GameState, id: PuzzleId): boolean => s.world.puzzles[id]?.solved === true;

export const isDungeonCleared = (s: GameState, id: DungeonId): boolean => s.world.dungeons[id]?.cleared === true;

export function puzzlesSolvedCount(s: GameState): number {
  let n = 0;
  for (const p of Object.values(s.world.puzzles)) {
    if (p.solved) n++;
  }
  return n;
}

export function bundleProgress(s: GameState, bundle: BundleId, slots: readonly string[]): { filled: number; total: number } {
  const donated = s.world.museum[bundle] ?? [];
  return { filled: donated.length, total: slots.length };
}

export const isBundleComplete = (s: GameState, bundle: BundleId, slots: readonly string[]): boolean =>
  bundleProgress(s, bundle, slots).filled >= slots.length;

// ---------------------------------------------------------------------------
// Void
// ---------------------------------------------------------------------------

export interface VoidView {
  active: boolean;
  round: number;
  bestRound: number;
  enemiesRemaining: number;
  secondsLeft: number;
  /** True on rounds that spawn a boss. */
  isBossRound: boolean;
  prestigeUnlocked: boolean;
}

export function voidView(s: GameState): VoidView {
  const v = s.world.void;
  const ticksLeft = Math.max(0, v.roundEndsAt - s.world.tick);
  return {
    active: v.active,
    round: v.round,
    bestRound: v.bestRound,
    enemiesRemaining: v.enemiesRemaining,
    secondsLeft: Math.ceil(ticksLeft / 20),
    isBossRound: v.round > 0 && v.round % BALANCE.void.bossEvery === 0,
    prestigeUnlocked: v.bestRound >= BALANCE.void.prestigeRound,
  };
}
