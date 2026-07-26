/**
 * Deterministic world generation. FROZEN after Wave 0.
 *
 * This is the single most important efficiency decision in the multiplayer
 * design: the room code hashes to a seed, and every peer generates a
 * byte-identical world from it. Initial world state therefore never crosses the
 * wire — only *changes* to it do. A joining player receives a few kilobytes of
 * "what has happened here" instead of a few megabytes of "what exists here".
 *
 * Two rules follow, and both are enforced by tests:
 *
 *  1. Generation must be a pure function of (seed, tables). No `Date.now()`, no
 *     `Math.random()`, no iteration over an unordered `Map` or `Object.keys` of
 *     a runtime-built object. A single ordering difference between two peers
 *     produces a world that diverges silently.
 *  2. Each concern draws from a NAMED forked substream. Adding a roll to loot
 *     generation must not shift terrain, or every existing save's world would
 *     change under the player's feet on the next release.
 */

import { Rng } from '../core/Rng';
import { asEntityId, asLandIndex, asTick, type EntityId, type LandIndex } from '../core/types';
import {
  LAND_COUNT,
  LAND_GRID_SIZE,
  LAND_TILE_SPAN,
  STARTING_LAND,
  TILE_SIZE,
  type BiomeId,
  type DungeonId,
  type NodeId,
  type NpcId,
  type PuzzleId,
} from '../data/ids';
import type { ResourceNodeEntity } from '../state/WorldState';
import type { PoiDef } from '../data/schema/world';
import { BALANCE } from '../data/balance';
import { biomeForLand } from '../state/createState';

/**
 * What worldgen needs to know about content, injected rather than imported.
 *
 * The inversion exists so worldgen could be written and fully tested before the
 * content tables landed, and so a test can generate a world from three fake
 * node types instead of needing the real twenty-four.
 */
export interface WorldgenTables {
  /** Spawnable nodes per biome, with relative weights and node HP. */
  nodesForBiome(biome: BiomeId): readonly { readonly node: NodeId; readonly weight: number; readonly hp: number; readonly size: readonly [number, number] }[];
  /** Puzzles anchored in a biome, assigned one per land at most. */
  puzzlesForBiome(biome: BiomeId): readonly PuzzleId[];
  /** Dungeons anchored in a biome. */
  dungeonsForBiome(biome: BiomeId): readonly DungeonId[];
  npcsForBiome(biome: BiomeId): readonly NpcId[];
}

export interface GeneratedWorld {
  resources: Record<string, ResourceNodeEntity>;
  pois: PoiDef[];
  /** Water tiles per land, as local tile indices. Bridged/filled later. */
  water: Record<number, number[]>;
}

/** Local tile index within a 12x12 parcel. */
const localIndex = (lx: number, ly: number): number => ly * LAND_TILE_SPAN + lx;

/** Absolute tile coords of a parcel's origin. */
export function landOrigin(land: number): { tx: number; ty: number } {
  return {
    tx: (land % LAND_GRID_SIZE) * LAND_TILE_SPAN,
    ty: Math.floor(land / LAND_GRID_SIZE) * LAND_TILE_SPAN,
  };
}

/** Which parcel a world-pixel position falls in, clamped to the grid. */
export function landAt(x: number, y: number): LandIndex {
  const span = LAND_TILE_SPAN * TILE_SIZE;
  const col = Math.min(LAND_GRID_SIZE - 1, Math.max(0, Math.floor(x / span)));
  const row = Math.min(LAND_GRID_SIZE - 1, Math.max(0, Math.floor(y / span)));
  return asLandIndex(row * LAND_GRID_SIZE + col);
}

/**
 * Water along parcel seams.
 *
 * Parcels are separated by water so that expansion is a deliberate act —
 * bridging or landfilling — rather than simply walking further. The starting
 * parcel is kept clear so a new player is never blocked in their first minute.
 */
function generateWater(land: number, rng: Rng): number[] {
  if (land === STARTING_LAND) return [];
  const water: number[] = [];
  const col = land % LAND_GRID_SIZE;
  const row = Math.floor(land / LAND_GRID_SIZE);
  // A seam exists only where there is a neighbouring parcel to separate from.
  const edges: { side: 'n' | 's' | 'e' | 'w'; present: boolean }[] = [
    { side: 'n', present: row > 0 },
    { side: 's', present: row < LAND_GRID_SIZE - 1 },
    { side: 'w', present: col > 0 },
    { side: 'e', present: col < LAND_GRID_SIZE - 1 },
  ];
  for (const { side, present } of edges) {
    if (!present) continue;
    // Leave a gap in each seam so a parcel is never fully walled off; the gap
    // position is seeded so it is the same on every peer.
    const gap = rng.int(2, LAND_TILE_SPAN - 2);
    for (let i = 0; i < LAND_TILE_SPAN; i++) {
      if (i === gap || i === gap + 1) continue;
      if (side === 'n') water.push(localIndex(i, 0));
      else if (side === 's') water.push(localIndex(i, LAND_TILE_SPAN - 1));
      else if (side === 'w') water.push(localIndex(0, i));
      else water.push(localIndex(LAND_TILE_SPAN - 1, i));
    }
  }
  // Sort so the array is order-stable regardless of edge iteration order.
  return [...new Set(water)].sort((a, b) => a - b);
}

/**
 * Scatter resource nodes on a parcel.
 *
 * Rejection sampling against occupied tiles rather than a Poisson-disc or
 * blue-noise scheme: the parcel is only 12x12 and holds at most ~18 nodes, so
 * the simple approach converges immediately and, more importantly, is trivially
 * reproducible across peers.
 */
function generateNodes(
  land: number,
  biome: BiomeId,
  tables: WorldgenTables,
  rng: Rng,
  water: ReadonlySet<number>,
  out: Record<string, ResourceNodeEntity>,
): void {
  const candidates = tables.nodesForBiome(biome);
  if (candidates.length === 0) return;

  const [minN, maxN] = BALANCE.world.nodesPerLand;
  const target = rng.int(minN, maxN + 1);
  const origin = landOrigin(land);
  const occupied = new Set<number>(water);

  // Keep the parcel centre clear: it is the spawn point on the starting parcel
  // and the natural place a player will want to build.
  if (land === STARTING_LAND) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) occupied.add(localIndex(6 + dx, 6 + dy));
    }
  }

  const weighted = candidates.map((c) => ({ value: c, weight: c.weight }));
  let placed = 0;
  // Bounded attempts so a densely-watered parcel cannot loop forever.
  for (let attempt = 0; attempt < target * 8 && placed < target; attempt++) {
    const pick = rng.weighted(weighted);
    const [w, h] = pick.size;
    const lx = rng.int(0, LAND_TILE_SPAN - w + 1);
    const ly = rng.int(0, LAND_TILE_SPAN - h + 1);

    let free = true;
    for (let dy = 0; dy < h && free; dy++) {
      for (let dx = 0; dx < w; dx++) {
        if (occupied.has(localIndex(lx + dx, ly + dy))) {
          free = false;
          break;
        }
      }
    }
    if (!free) continue;

    for (let dy = 0; dy < h; dy++) {
      for (let dx = 0; dx < w; dx++) occupied.add(localIndex(lx + dx, ly + dy));
    }

    // Ids are derived from position rather than a counter, so a node's identity
    // is stable across regeneration and independent of placement order.
    const id: EntityId = asEntityId(`n:${land}:${localIndex(lx, ly)}`);
    out[id] = {
      id,
      node: pick.node,
      tx: origin.tx + lx,
      ty: origin.ty + ly,
      land: asLandIndex(land),
      hp: pick.hp,
      respawnAt: asTick(0),
    };
    placed++;
  }
}

/**
 * Place points of interest.
 *
 * Puzzles, dungeons, NPCs and shrines are distributed one-per-parcel at most,
 * deterministically, and never on the starting parcel — the first parcel should
 * teach the core loop without a locked door in the middle of it.
 */
function generatePois(tables: WorldgenTables, rng: Rng): PoiDef[] {
  const pois: PoiDef[] = [];
  // Group parcels by biome in ascending index order, so the assignment is a
  // pure function of the seed and not of object iteration order.
  const byBiome = new Map<BiomeId, number[]>();
  for (let land = 0; land < LAND_COUNT; land++) {
    if (land === STARTING_LAND) continue;
    const b = biomeForLand(land);
    const list = byBiome.get(b);
    if (list === undefined) byBiome.set(b, [land]);
    else list.push(land);
  }

  // Iterate biomes in a fixed declared order, never Map insertion order.
  const biomeOrder: BiomeId[] = ['grass', 'desert', 'winter', 'graveyard', 'fire', 'void'];
  for (const biome of biomeOrder) {
    const lands = byBiome.get(biome);
    if (lands === undefined || lands.length === 0) continue;
    const pool = rng.shuffle([...lands]);
    let cursor = 0;
    const take = (): number | undefined => pool[cursor++];

    for (const dungeon of tables.dungeonsForBiome(biome)) {
      const land = take();
      if (land === undefined) break;
      pois.push({ kind: 'dungeon', ref: dungeon, land, tx: 6, ty: 6 });
    }
    for (const puzzle of tables.puzzlesForBiome(biome)) {
      const land = take();
      if (land === undefined) break;
      pois.push({ kind: 'puzzle', ref: puzzle, land, tx: rng.int(3, 9), ty: rng.int(3, 9) });
    }
    for (const npc of tables.npcsForBiome(biome)) {
      const land = take();
      if (land === undefined) break;
      pois.push({ kind: 'npc', ref: npc, land, tx: rng.int(3, 9), ty: rng.int(3, 9) });
    }
    // Exactly one shrine per biome, which is what keeps the shrine cooldown
    // curve meaningful rather than trivially parallelised.
    const shrineLand = take();
    if (shrineLand !== undefined) {
      pois.push({ kind: 'shrine', ref: `shrine_${biome}`, land: shrineLand, tx: 6, ty: 4 });
    }
  }

  // The museum and the void portal go on the starting parcel so they are
  // reachable from the first minute and act as visible long-term goals.
  pois.push({ kind: 'museum', ref: 'museum', land: STARTING_LAND, tx: 2, ty: 2 });
  pois.push({ kind: 'portal', ref: 'void', land: STARTING_LAND, tx: 9, ty: 2 });

  return pois;
}

/**
 * Generate everything derivable from the seed.
 *
 * Each concern gets its own named substream via `Rng.fork`, which does not
 * advance the parent. That isolation is what lets a later release add a loot
 * roll without shifting terrain in existing worlds.
 */
export function generateWorld(seed: number, tables: WorldgenTables): GeneratedWorld {
  const root = new Rng(seed);
  const resources: Record<string, ResourceNodeEntity> = {};
  const water: Record<number, number[]> = {};

  for (let land = 0; land < LAND_COUNT; land++) {
    const biome = biomeForLand(land);
    const w = generateWater(land, root.fork(`water:${land}`));
    water[land] = w;
    generateNodes(land, biome, tables, root.fork(`nodes:${land}`), new Set(w), resources);
  }

  return { resources, pois: generatePois(tables, root.fork('pois')), water };
}
