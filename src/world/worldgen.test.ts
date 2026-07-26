import { describe, expect, it } from 'vitest';
import { generateWorld, landAt, landOrigin, type WorldgenTables } from './worldgen';
import { biomeForLand } from '../state/createState';
import {
  LAND_COUNT,
  LAND_GRID_SIZE,
  LAND_TILE_SPAN,
  STARTING_LAND,
  TILE_SIZE,
  type BiomeId,
  type NodeId,
} from '../data/ids';
import { hashString } from '../core/Rng';

/**
 * Fake content tables.
 *
 * Worldgen takes its tables by injection precisely so these tests can run
 * against three node types instead of the real twenty-four, and so they cannot
 * break when a content agent retunes a spawn weight.
 */
function tables(over: Partial<WorldgenTables> = {}): WorldgenTables {
  const nodes: Record<string, { node: NodeId; weight: number; hp: number; size: readonly [number, number] }[]> = {
    grass: [
      { node: 'tree', weight: 5, hp: 3, size: [1, 2] },
      { node: 'rock', weight: 4, hp: 4, size: [1, 1] },
      { node: 'bush', weight: 2, hp: 1, size: [1, 1] },
    ],
    desert: [
      { node: 'cactus', weight: 5, hp: 2, size: [1, 1] },
      { node: 'rock', weight: 3, hp: 4, size: [1, 1] },
    ],
    winter: [{ node: 'pine_tree', weight: 6, hp: 3, size: [1, 2] }],
    graveyard: [{ node: 'dead_tree', weight: 6, hp: 3, size: [1, 2] }],
    fire: [{ node: 'obsidian_rock', weight: 6, hp: 6, size: [1, 1] }],
    void: [{ node: 'void_rock', weight: 6, hp: 8, size: [1, 1] }],
  };
  return {
    nodesForBiome: (b) => nodes[b] ?? [],
    puzzlesForBiome: (b) => (b === 'grass' ? ['rainbow_pond', 'four_pillars'] : []),
    dungeonsForBiome: (b) => (b === 'desert' ? ['ancient_tomb'] : []),
    npcsForBiome: (b) => (b === 'grass' ? ['old_man', 'druid'] : []),
    ...over,
  };
}

describe('worldgen determinism', () => {
  it('produces identical output for the same seed', () => {
    // The whole multiplayer design rests on this one property: if it fails,
    // peers silently diverge and no amount of state syncing recovers it.
    const a = generateWorld(4242, tables());
    const b = generateWorld(4242, tables());
    expect(a).toEqual(b);
  });

  it('produces different output for different seeds', () => {
    const a = generateWorld(1, tables());
    const b = generateWorld(2, tables());
    expect(a.resources).not.toEqual(b.resources);
  });

  it('survives 200 arbitrary room-code-derived seeds without throwing', () => {
    const codes = ['ABCDEF', 'FORGER', 'QQQQQQ', 'A4C7EK'];
    for (let i = 0; i < 200; i++) {
      const seed = hashString(`${codes[i % codes.length]}${i}`);
      const w = generateWorld(seed, tables());
      expect(Object.keys(w.resources).length).toBeGreaterThan(0);
      expect(w.pois.length).toBeGreaterThan(0);
    }
  });

  it('is stable against a golden hash for a pinned seed', () => {
    // Catches an accidental worldgen change that would silently alter every
    // existing save's terrain on the next release.
    const w = generateWorld(31337, tables());
    const canonical = Object.keys(w.resources)
      .sort()
      .map((k) => {
        const n = w.resources[k];
        return n === undefined ? '' : `${k}|${n.node}|${n.tx},${n.ty}|${n.hp}`;
      })
      .join(';');
    expect(hashString(canonical)).toMatchInlineSnapshot(`3541667177`);
  });

  it('does not depend on table iteration order for POI placement', () => {
    // Two tables that return the same content should place identically; if POI
    // assignment leaked an object-key order, this would differ.
    const t1 = tables();
    const t2 = tables({ nodesForBiome: t1.nodesForBiome });
    expect(generateWorld(99, t1).pois).toEqual(generateWorld(99, t2).pois);
  });
});

describe('worldgen invariants', () => {
  const world = generateWorld(777, tables());

  it('generates water for every land', () => {
    expect(Object.keys(world.water)).toHaveLength(LAND_COUNT);
  });

  it('leaves the starting land free of water so a new player is never blocked', () => {
    expect(world.water[STARTING_LAND]).toEqual([]);
  });

  it('never places a node on a water tile', () => {
    for (const node of Object.values(world.resources)) {
      const origin = landOrigin(node.land);
      const local = (node.ty - origin.ty) * LAND_TILE_SPAN + (node.tx - origin.tx);
      expect(world.water[node.land]).not.toContain(local);
    }
  });

  it('keeps every node inside its own land parcel', () => {
    for (const node of Object.values(world.resources)) {
      const origin = landOrigin(node.land);
      expect(node.tx).toBeGreaterThanOrEqual(origin.tx);
      expect(node.ty).toBeGreaterThanOrEqual(origin.ty);
      // Trees are 1x2, so the origin may sit one tile short of the far edge.
      expect(node.tx).toBeLessThan(origin.tx + LAND_TILE_SPAN);
      expect(node.ty).toBeLessThan(origin.ty + LAND_TILE_SPAN);
    }
  });

  it('only spawns nodes declared for that land’s biome', () => {
    const t = tables();
    for (const node of Object.values(world.resources)) {
      const allowed = t.nodesForBiome(biomeForLand(node.land)).map((n) => n.node);
      expect(allowed).toContain(node.node);
    }
  });

  it('leaves a walkable gap in every water seam', () => {
    // A fully-walled parcel would be unreachable without a landfill the player
    // cannot yet craft, which is a soft lock.
    for (let land = 0; land < LAND_COUNT; land++) {
      const w = world.water[land];
      if (w === undefined || w.length === 0) continue;
      const col = land % LAND_GRID_SIZE;
      const row = Math.floor(land / LAND_GRID_SIZE);
      const edgeCount = [row > 0, row < LAND_GRID_SIZE - 1, col > 0, col < LAND_GRID_SIZE - 1].filter(Boolean).length;
      // Each seam contributes LAND_TILE_SPAN - 2 tiles, minus shared corners.
      expect(w.length).toBeLessThan(edgeCount * LAND_TILE_SPAN);
    }
  });

  it('places every declared dungeon, puzzle, npc and one shrine per biome', () => {
    const kinds = world.pois.map((p) => p.kind);
    expect(world.pois.filter((p) => p.kind === 'dungeon')).toHaveLength(1);
    expect(world.pois.filter((p) => p.kind === 'puzzle')).toHaveLength(2);
    expect(world.pois.filter((p) => p.kind === 'npc')).toHaveLength(2);
    // Five, not six: void is portal-only and has no parcel on the 7x7 grid, so
    // it gets no grid shrine. That matches the spec's "5 shrines, one per
    // biome" — the void's own blessing comes from clearing its rounds instead.
    expect(world.pois.filter((p) => p.kind === 'shrine')).toHaveLength(5);
    expect(kinds).toContain('museum');
    expect(kinds).toContain('portal');
  });

  it('never anchors a puzzle, dungeon or npc on the starting land', () => {
    for (const poi of world.pois) {
      if (poi.kind === 'museum' || poi.kind === 'portal') continue;
      expect(poi.land).not.toBe(STARTING_LAND);
    }
  });

  it('assigns at most one shrine, dungeon or puzzle to a given land', () => {
    const seen = new Set<number>();
    for (const poi of world.pois) {
      if (poi.kind === 'museum' || poi.kind === 'portal') continue;
      expect(seen.has(poi.land)).toBe(false);
      seen.add(poi.land);
    }
  });
});

describe('land coordinate helpers', () => {
  it('round-trips landOrigin through landAt', () => {
    for (let land = 0; land < LAND_COUNT; land++) {
      const o = landOrigin(land);
      // Sample the parcel centre rather than its origin, which lies exactly on
      // the boundary shared with the previous parcel.
      const cx = (o.tx + LAND_TILE_SPAN / 2) * TILE_SIZE;
      const cy = (o.ty + LAND_TILE_SPAN / 2) * TILE_SIZE;
      expect(landAt(cx, cy)).toBe(land);
    }
  });

  it('clamps out-of-bounds positions into the grid', () => {
    expect(landAt(-9999, -9999)).toBe(0);
    expect(landAt(9e6, 9e6)).toBe(LAND_COUNT - 1);
  });
});

describe('biome layout', () => {
  it('puts a 3x3 grass core at the centre', () => {
    for (let row = 2; row <= 4; row++) {
      for (let col = 2; col <= 4; col++) {
        expect(biomeForLand(row * LAND_GRID_SIZE + col)).toBe<BiomeId>('grass');
      }
    }
  });

  it('places each biome on its documented side so directions transfer between worlds', () => {
    expect(biomeForLand(3)).toBe<BiomeId>('winter'); // north
    expect(biomeForLand(45)).toBe<BiomeId>('fire'); // south
    expect(biomeForLand(21)).toBe<BiomeId>('graveyard'); // west
    expect(biomeForLand(27)).toBe<BiomeId>('desert'); // east
  });

  it('assigns every land a biome, and never void (which is portal-only)', () => {
    for (let i = 0; i < LAND_COUNT; i++) {
      expect(biomeForLand(i)).not.toBe<BiomeId>('void');
    }
  });
});
