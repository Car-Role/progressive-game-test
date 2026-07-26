/**
 * BuildSystem integration tests.
 *
 * Two of these are anti-regression tests for specific, named design promises
 * rather than for code paths:
 *
 *  - every one of the 35 structures can be demolished, asserted by iterating the
 *    frozen id list, so a future "protected structure" check cannot slip in
 *    without turning this file red;
 *  - two seats building simultaneously never mint colliding entity ids, which is
 *    the partition bug the `p<seat>:` namespace exists to prevent.
 */

import { describe, expect, it } from 'vitest';
import { simWith, type SimHarness } from '../test/fixtures/SimHarness';
import { createBuildSystem } from './BuildSystem';
import { RECIPES, buildRecipeId } from '../data/recipes';
import { STRUCTURES } from '../data/structures';
import { BIOMES } from '../data/biomes';
import {
  LAND_GRID_SIZE,
  LAND_TILE_SPAN,
  STARTING_LAND,
  STRUCTURE_IDS,
  type ItemId,
  type StructureId,
} from '../data/ids';
import { asEntityId, asLandIndex, asPlayerId, asPlayerNum, asTick, type PlayerId } from '../core/types';
import { generateWorld, type WorldgenTables } from '../world/worldgen';
import { landCost } from '../state/selectors/world';

const P2: PlayerId = asPlayerId('p2');

const NO_CONTENT: WorldgenTables = {
  nodesForBiome: () => [],
  puzzlesForBiome: () => [],
  dungeonsForBiome: () => [],
  npcsForBiome: () => [],
};

/** Water map for a seed, derived exactly the way the system derives it. */
function waterOf(seed: number): Record<number, number[]> {
  return generateWorld(seed, NO_CONTENT).water;
}

const tileOf = (land: number, lx: number, ly: number): { tx: number; ty: number } => ({
  tx: (land % LAND_GRID_SIZE) * LAND_TILE_SPAN + lx,
  ty: Math.floor(land / LAND_GRID_SIZE) * LAND_TILE_SPAN + ly,
});

function sim(players = 1): SimHarness {
  return simWith(createBuildSystem, { players });
}

function own(h: SimHarness, land: number): void {
  h.store.txn('test:own', (s) => {
    const l = s.world.lands[land];
    if (l !== undefined) l.owned = true;
  });
}

/** Hand over `mul` times the build cost, bypassing stack limits. */
function fund(h: SimHarness, def: StructureId, who: PlayerId = h.me, mul = 1): void {
  for (const input of RECIPES[buildRecipeId(def)]?.inputs ?? []) {
    h.giveItem(input.item, input.n * mul, who);
  }
}

/** Drop a structure straight into the world, bypassing placement. Used where the
 *  test is about demolition rather than about where a thing may stand. */
function place(h: SimHarness, def: StructureId, tx: number, ty: number, land = STARTING_LAND): string {
  const id = `p1:test_${def}`;
  h.store.txn('test:place', (s) => {
    s.world.structures[id] = {
      id: asEntityId(id),
      def,
      tx,
      ty,
      land: asLandIndex(land),
      builtBy: asPlayerNum(1),
      progress: 0,
      buffer: {},
      job: null,
      nuclear: false,
      auraDirty: false,
    };
  });
  return id;
}

const reasons = (h: SimHarness): string[] => h.rejections().map((r) => r.reason);

describe('BuildSystem — placement', () => {
  it('places a structure on owned land and emits StructureBuilt', () => {
    const h = sim();
    fund(h, 'furnace');
    const at = tileOf(STARTING_LAND, 4, 4);
    h.do({ t: 'Build', def: 'furnace', tx: at.tx, ty: at.ty });

    expect(h.rejections()).toHaveLength(0);
    const built = Object.values(h.state.world.structures);
    expect(built).toHaveLength(1);
    expect(built[0]?.def).toBe('furnace');
    expect(h.last('StructureBuilt')?.def).toBe('furnace');
  });

  it('increments structuresBuilt', () => {
    const h = sim();
    fund(h, 'torch', h.me, 3);
    h.do({ t: 'Build', def: 'torch', tx: tileOf(STARTING_LAND, 2, 2).tx, ty: tileOf(STARTING_LAND, 2, 2).ty });
    h.do({ t: 'Build', def: 'torch', tx: tileOf(STARTING_LAND, 3, 2).tx, ty: tileOf(STARTING_LAND, 3, 2).ty });
    expect(h.state.players[h.me]?.stats.structuresBuilt).toBe(2);
  });

  it('mints a seat-namespaced id from the world counter', () => {
    const h = sim();
    fund(h, 'torch');
    const at = tileOf(STARTING_LAND, 5, 5);
    h.do({ t: 'Build', def: 'torch', tx: at.tx, ty: at.ty });
    expect(Object.keys(h.state.world.structures)[0]).toMatch(/^p1:\d+$/);
  });

  it('rejects an occupied tile', () => {
    const h = sim();
    fund(h, 'furnace', h.me, 2);
    const at = tileOf(STARTING_LAND, 4, 4);
    h.do({ t: 'Build', def: 'furnace', tx: at.tx, ty: at.ty });
    h.do({ t: 'Build', def: 'furnace', tx: at.tx, ty: at.ty });
    expect(reasons(h)).toEqual(['occupied']);
  });

  it('rejects a tile occupied by another structure’s footprint, not just its origin', () => {
    const h = sim();
    fund(h, 'factory');
    fund(h, 'torch');
    const at = tileOf(STARTING_LAND, 4, 4);
    h.do({ t: 'Build', def: 'factory', tx: at.tx, ty: at.ty });
    // The factory is 2x2; its far corner must also be blocked.
    h.do({ t: 'Build', def: 'torch', tx: at.tx + 1, ty: at.ty + 1 });
    expect(reasons(h)).toEqual(['occupied']);
  });

  it('rejects unowned land', () => {
    const h = sim();
    fund(h, 'furnace');
    const at = tileOf(STARTING_LAND + 1, 4, 4);
    h.do({ t: 'Build', def: 'furnace', tx: at.tx, ty: at.ty });
    expect(reasons(h)).toEqual(['notOwned']);
    expect(Object.keys(h.state.world.structures)).toHaveLength(0);
  });

  it('rejects a footprint that straddles two parcels', () => {
    const h = sim();
    own(h, STARTING_LAND + 1);
    fund(h, 'museum');
    // 3x2 starting at the parcel's last column spills into the neighbour.
    const at = tileOf(STARTING_LAND, LAND_TILE_SPAN - 1, 4);
    h.do({ t: 'Build', def: 'museum', tx: at.tx, ty: at.ty });
    expect(reasons(h)).toEqual(['invalidPlacement']);
  });

  it('enforces maxCount — the museum is unique', () => {
    const h = sim();
    fund(h, 'museum', h.me, 2);
    const a = tileOf(STARTING_LAND, 1, 1);
    const b = tileOf(STARTING_LAND, 6, 6);
    h.do({ t: 'Build', def: 'museum', tx: a.tx, ty: a.ty });
    h.do({ t: 'Build', def: 'museum', tx: b.tx, ty: b.ty });
    expect(reasons(h)).toEqual(['alreadyDone']);
    expect(Object.keys(h.state.world.structures)).toHaveLength(1);
  });

  it('enforces maxCount for the vault (4)', () => {
    const h = sim();
    fund(h, 'vault', h.me, 6);
    for (let i = 0; i < 5; i++) {
      const at = tileOf(STARTING_LAND, i, 9);
      h.do({ t: 'Build', def: 'vault', tx: at.tx, ty: at.ty });
    }
    expect(Object.keys(h.state.world.structures)).toHaveLength(4);
    expect(reasons(h)).toEqual(['alreadyDone']);
  });

  it('rejects a water-only structure on dry land', () => {
    const h = sim();
    fund(h, 'bridge');
    const at = tileOf(STARTING_LAND, 4, 4);
    h.do({ t: 'Build', def: 'bridge', tx: at.tx, ty: at.ty });
    expect(reasons(h)).toEqual(['invalidPlacement']);
  });

  it('rejects a land-only structure on water', () => {
    const h = sim();
    const land = STARTING_LAND + 1;
    own(h, land);
    const wet = waterOf(h.state.world.seed)[land]?.[0];
    expect(wet).toBeDefined();
    const lx = (wet ?? 0) % LAND_TILE_SPAN;
    const ly = Math.floor((wet ?? 0) / LAND_TILE_SPAN);
    fund(h, 'furnace');
    const at = tileOf(land, lx, ly);
    h.do({ t: 'Build', def: 'furnace', tx: at.tx, ty: at.ty });
    expect(reasons(h)).toEqual(['invalidPlacement']);
  });

  it('accepts a water-only structure on a water tile', () => {
    const h = sim();
    const land = STARTING_LAND + 1;
    own(h, land);
    const wet = waterOf(h.state.world.seed)[land]?.[0] ?? 0;
    const at = tileOf(land, wet % LAND_TILE_SPAN, Math.floor(wet / LAND_TILE_SPAN));
    fund(h, 'bridge');
    h.do({ t: 'Build', def: 'bridge', tx: at.tx, ty: at.ty });
    expect(h.rejections()).toHaveLength(0);
  });

  it('enforces adjacentTo:[water] — a fish trap inland is refused', () => {
    const h = sim();
    fund(h, 'fish_trap');
    // The starting parcel has no water at all, so nothing on it is a shore.
    const at = tileOf(STARTING_LAND, 6, 6);
    h.do({ t: 'Build', def: 'fish_trap', tx: at.tx, ty: at.ty });
    expect(reasons(h)).toEqual(['invalidPlacement']);
  });

  it('enforces adjacentTo:[water] — a fish trap beside water is accepted', () => {
    const h = sim();
    const land = STARTING_LAND + 1;
    own(h, land);
    const water = new Set(waterOf(h.state.world.seed)[land] ?? []);
    // Find a dry tile orthogonally touching water inside the parcel.
    let found: { tx: number; ty: number } | null = null;
    for (let ly = 0; ly < LAND_TILE_SPAN && found === null; ly++) {
      for (let lx = 0; lx < LAND_TILE_SPAN; lx++) {
        const local = ly * LAND_TILE_SPAN + lx;
        if (water.has(local)) continue;
        const touches = [
          [lx, ly - 1],
          [lx, ly + 1],
          [lx - 1, ly],
          [lx + 1, ly],
        ].some(([nx, ny]) => {
          if (nx === undefined || ny === undefined) return false;
          if (nx < 0 || ny < 0 || nx >= LAND_TILE_SPAN || ny >= LAND_TILE_SPAN) return false;
          return water.has(ny * LAND_TILE_SPAN + nx);
        });
        if (touches) {
          found = tileOf(land, lx, ly);
          break;
        }
      }
    }
    expect(found).not.toBeNull();
    fund(h, 'fish_trap');
    h.do({ t: 'Build', def: 'fish_trap', tx: found?.tx ?? 0, ty: found?.ty ?? 0 });
    expect(h.rejections()).toHaveLength(0);
  });

  it('consumes nothing when resources are insufficient', () => {
    const h = sim();
    h.giveItem('stone', 5);
    const at = tileOf(STARTING_LAND, 4, 4);
    h.do({ t: 'Build', def: 'furnace', tx: at.tx, ty: at.ty });
    expect(reasons(h)).toEqual(['insufficientItems']);
    expect(h.countItem('stone')).toBe(5);
    expect(Object.keys(h.state.world.structures)).toHaveLength(0);
  });

  it('charges exactly the build recipe inputs', () => {
    const h = sim();
    fund(h, 'furnace', h.me, 2);
    const at = tileOf(STARTING_LAND, 4, 4);
    h.do({ t: 'Build', def: 'furnace', tx: at.tx, ty: at.ty });
    for (const input of RECIPES[buildRecipeId('furnace')]?.inputs ?? []) {
      expect(h.countItem(input.item)).toBe(input.n);
    }
  });

  it('marks neighbouring structures auraDirty on build', () => {
    const h = sim();
    const id = place(h, 'furnace', tileOf(STARTING_LAND, 2, 2).tx, tileOf(STARTING_LAND, 2, 2).ty);
    expect(h.state.world.structures[id]?.auraDirty).toBe(false);
    fund(h, 'power_plant');
    const at = tileOf(STARTING_LAND, 4, 4);
    h.do({ t: 'Build', def: 'power_plant', tx: at.tx, ty: at.ty });
    expect(h.state.world.structures[id]?.auraDirty).toBe(true);
  });

  it('refuses to build on a non-host peer', () => {
    const h = simWith(createBuildSystem, { isHost: false });
    fund(h, 'torch');
    const at = tileOf(STARTING_LAND, 4, 4);
    h.do({ t: 'Build', def: 'torch', tx: at.tx, ty: at.ty });
    expect(reasons(h)).toEqual(['notHost']);
  });
});

describe('BuildSystem — entity ids', () => {
  it('two seats building 100 structures each never collide', () => {
    const h = sim(2);
    own(h, STARTING_LAND + 1);
    fund(h, 'flag', h.me, 400);
    fund(h, 'flag', P2, 400);

    const water = waterOf(h.state.world.seed);
    const tiles: { tx: number; ty: number }[] = [];
    for (const land of [STARTING_LAND, STARTING_LAND + 1]) {
      const wet = new Set(water[land] ?? []);
      for (let ly = 0; ly < LAND_TILE_SPAN; ly++) {
        for (let lx = 0; lx < LAND_TILE_SPAN; lx++) {
          if (wet.has(ly * LAND_TILE_SPAN + lx)) continue;
          tiles.push(tileOf(land, lx, ly));
        }
      }
    }
    expect(tiles.length).toBeGreaterThanOrEqual(200);
    // Interleave the seats, which is what a partition-then-merge looks like.
    for (let i = 0; i < 100; i++) {
      const a = tiles[i];
      const b = tiles[i + 100];
      if (a === undefined || b === undefined) continue;
      h.send({ t: 'Build', def: 'flag', tx: a.tx, ty: a.ty }, h.me);
      h.send({ t: 'Build', def: 'flag', tx: b.tx, ty: b.ty }, P2);
      h.tick(1);
    }

    const ids = Object.keys(h.state.world.structures);
    expect(ids).toHaveLength(200);
    expect(new Set(ids).size).toBe(200);
    expect(ids.filter((i) => i.startsWith('p1:'))).toHaveLength(100);
    expect(ids.filter((i) => i.startsWith('p2:'))).toHaveLength(100);
  });
});

describe('BuildSystem — demolish', () => {
  it('accepts every one of the 35 structure ids — no exceptions, ever', () => {
    expect(STRUCTURE_IDS).toHaveLength(35);
    for (const def of STRUCTURE_IDS) {
      const h = sim();
      const id = place(h, def, tileOf(STARTING_LAND, 4, 4).tx, tileOf(STARTING_LAND, 4, 4).ty);
      h.do({ t: 'Demolish', structure: asEntityId(id) });
      expect(h.rejections(), `Demolish was refused for '${def}'`).toHaveLength(0);
      expect(h.state.world.structures[id]).toBeUndefined();
      expect(h.last('StructureDemolished')?.def).toBe(def);
      h.destroy();
    }
  });

  it('refunds the declared fraction of the build cost', () => {
    const h = sim();
    const def: StructureId = 'furnace';
    const id = place(h, def, tileOf(STARTING_LAND, 4, 4).tx, tileOf(STARTING_LAND, 4, 4).ty);
    h.do({ t: 'Demolish', structure: asEntityId(id) });
    const frac = STRUCTURES[def].refund;
    for (const input of RECIPES[buildRecipeId(def)]?.inputs ?? []) {
      expect(h.countItem(input.item)).toBe(Math.floor(input.n * frac));
    }
  });

  it('refunds in full where refund is 1', () => {
    const h = sim();
    const id = place(h, 'torch', tileOf(STARTING_LAND, 4, 4).tx, tileOf(STARTING_LAND, 4, 4).ty);
    h.do({ t: 'Demolish', structure: asEntityId(id) });
    expect(h.countItem('wood')).toBe(2);
    expect(h.countItem('coal')).toBe(1);
  });

  it('returns buffered output rather than deleting it', () => {
    const h = sim();
    const id = place(h, 'mining_rod', tileOf(STARTING_LAND, 4, 4).tx, tileOf(STARTING_LAND, 4, 4).ty);
    h.store.txn('test:buffer', (s) => {
      const st = s.world.structures[id];
      if (st !== undefined) st.buffer = { iron_ore: 17, coal: 4 };
    });
    h.do({ t: 'Demolish', structure: asEntityId(id) });
    expect(h.countItem('iron_ore')).toBe(17);
    expect(h.countItem('coal')).toBeGreaterThanOrEqual(4);
  });

  it('spills a refund that does not fit to the ground instead of deleting it', () => {
    const h = sim();
    const id = place(h, 'storage_chest', tileOf(STARTING_LAND, 4, 4).tx, tileOf(STARTING_LAND, 4, 4).ty);
    h.store.txn('test:fill', (s) => {
      const p = s.players[h.me];
      if (p === undefined) return;
      // Fill every slot with something that cannot merge with the refund.
      for (let i = 0; i < p.inventory.length; i++) p.inventory[i] = { item: 'ruby' as ItemId, n: 1 };
      const st = s.world.structures[id];
      if (st !== undefined) st.buffer = { fish: 9 };
    });
    h.do({ t: 'Demolish', structure: asEntityId(id) });
    const dropped = Object.values(h.state.world.drops);
    expect(dropped.length).toBeGreaterThan(0);
    expect(dropped.some((d) => d.item === 'fish' && d.n === 9)).toBe(true);
  });

  it('increments structuresDemolished', () => {
    const h = sim();
    const id = place(h, 'fence', tileOf(STARTING_LAND, 4, 4).tx, tileOf(STARTING_LAND, 4, 4).ty);
    h.do({ t: 'Demolish', structure: asEntityId(id) });
    expect(h.state.players[h.me]?.stats.structuresDemolished).toBe(1);
  });

  it('rejects an unknown structure with notFound', () => {
    const h = sim();
    h.do({ t: 'Demolish', structure: asEntityId('p9:404') });
    expect(reasons(h)).toEqual(['notFound']);
  });

  it('marks neighbours auraDirty on demolish so auras recompute', () => {
    const h = sim();
    const plant = place(h, 'power_plant', tileOf(STARTING_LAND, 4, 4).tx, tileOf(STARTING_LAND, 4, 4).ty);
    const furnace = place(h, 'furnace', tileOf(STARTING_LAND, 6, 4).tx, tileOf(STARTING_LAND, 6, 4).ty);
    h.store.txn('test:clean', (s) => {
      const st = s.world.structures[furnace];
      if (st !== undefined) st.auraDirty = false;
    });
    h.do({ t: 'Demolish', structure: asEntityId(plant) });
    expect(h.state.world.structures[furnace]?.auraDirty).toBe(true);
  });
});

describe('BuildSystem — nuclear', () => {
  it('applies to an upgradeable structure and consumes the machinery', () => {
    const h = sim();
    const id = place(h, 'furnace', tileOf(STARTING_LAND, 4, 4).tx, tileOf(STARTING_LAND, 4, 4).ty);
    h.giveItem('nuclear_machinery', 1);
    h.do({ t: 'ApplyNuclear', structure: asEntityId(id) });
    expect(h.state.world.structures[id]?.nuclear).toBe(true);
    expect(h.countItem('nuclear_machinery')).toBe(0);
    expect(h.last('NuclearApplied')?.structure).toBe(id);
  });

  it('rejects a structure that is not nuclearUpgradeable', () => {
    const h = sim();
    const id = place(h, 'bank', tileOf(STARTING_LAND, 4, 4).tx, tileOf(STARTING_LAND, 4, 4).ty);
    h.giveItem('nuclear_machinery', 1);
    h.do({ t: 'ApplyNuclear', structure: asEntityId(id) });
    expect(reasons(h)).toEqual(['notPermitted']);
    expect(h.countItem('nuclear_machinery')).toBe(1);
  });

  it('rejects a second application', () => {
    const h = sim();
    const id = place(h, 'furnace', tileOf(STARTING_LAND, 4, 4).tx, tileOf(STARTING_LAND, 4, 4).ty);
    h.giveItem('nuclear_machinery', 2);
    h.do({ t: 'ApplyNuclear', structure: asEntityId(id) });
    h.do({ t: 'ApplyNuclear', structure: asEntityId(id) });
    expect(reasons(h)).toEqual(['alreadyDone']);
    expect(h.countItem('nuclear_machinery')).toBe(1);
  });

  it('rejects without machinery and consumes nothing', () => {
    const h = sim();
    const id = place(h, 'furnace', tileOf(STARTING_LAND, 4, 4).tx, tileOf(STARTING_LAND, 4, 4).ty);
    h.do({ t: 'ApplyNuclear', structure: asEntityId(id) });
    expect(reasons(h)).toEqual(['insufficientItems']);
    expect(h.state.world.structures[id]?.nuclear).toBe(false);
  });
});

describe('BuildSystem — land', () => {
  const coins = (h: SimHarness, n: number, who: PlayerId = h.me): void => {
    h.store.txn('test:coins', (s) => {
      const p = s.players[who];
      if (p !== undefined) p.coins = n;
    });
  };

  it('buys a parcel adjacent to one already owned', () => {
    const h = sim();
    coins(h, 100_000);
    const land = asLandIndex(STARTING_LAND + 1);
    h.do({ t: 'BuyLand', land });
    expect(h.rejections()).toHaveLength(0);
    expect(h.state.world.lands[land]?.owned).toBe(true);
    expect(h.last('LandBought')?.land).toBe(land);
    expect(h.last('CoinsChanged')?.delta).toBeLessThan(0);
    expect(h.state.players[h.me]?.stats.landsBought).toBe(1);
  });

  it('rejects a non-adjacent parcel with notAdjacent', () => {
    const h = sim();
    coins(h, 1_000_000);
    h.do({ t: 'BuyLand', land: asLandIndex(0) });
    expect(reasons(h)).toEqual(['notAdjacent']);
    expect(h.state.world.lands[0]?.owned).toBe(false);
  });

  it('rejects a parcel already owned', () => {
    const h = sim();
    coins(h, 1_000_000);
    h.do({ t: 'BuyLand', land: asLandIndex(STARTING_LAND) });
    expect(reasons(h)).toEqual(['alreadyDone']);
  });

  it('rejects with insufficientCoins and takes nothing', () => {
    const h = sim();
    coins(h, 1);
    h.do({ t: 'BuyLand', land: asLandIndex(STARTING_LAND + 1) });
    expect(reasons(h)).toEqual(['insufficientCoins']);
    expect(h.state.players[h.me]?.coins).toBe(1);
    expect(h.state.world.lands[STARTING_LAND + 1]?.owned).toBe(false);
  });

  it('charges the biome cost curve, which rises with parcels owned in that biome', () => {
    const h = sim();
    coins(h, 1_000_000);
    const grass = BIOMES.grass;
    const first = landCost(h.state, STARTING_LAND + 1, grass.landCostBase, grass.landCostGrowth);
    h.do({ t: 'BuyLand', land: asLandIndex(STARTING_LAND + 1) });
    expect(h.last('LandBought')?.cost).toBe(first);

    const second = landCost(h.state, STARTING_LAND - 1, grass.landCostBase, grass.landCostGrowth);
    expect(second).toBeGreaterThan(first);
    h.clearEvents();
    h.do({ t: 'BuyLand', land: asLandIndex(STARTING_LAND - 1) });
    expect(h.last('LandBought')?.cost).toBe(second);
  });

  it('prices a later biome above grass', () => {
    const h = sim();
    const grass = BIOMES.grass;
    const fire = BIOMES.fire;
    // 45 is in the fire band (row 6), 25 is grass.
    expect(landCost(h.state, 45, fire.landCostBase, fire.landCostGrowth)).toBeGreaterThan(
      landCost(h.state, 25, grass.landCostBase, grass.landCostGrowth),
    );
  });

  it('land is SHARED — player 2 builds on what player 1 paid for', () => {
    const h = sim(2);
    h.store.txn('test:coins', (s) => {
      const p = s.players[h.me];
      if (p !== undefined) p.coins = 1_000_000;
    });
    const land = STARTING_LAND + 1;
    h.do({ t: 'BuyLand', land: asLandIndex(land) });
    expect(h.state.players[P2]?.coins).toBe(0);

    fund(h, 'torch', P2);
    const at = tileOf(land, 6, 6);
    h.do({ t: 'Build', def: 'torch', tx: at.tx, ty: at.ty }, P2);
    expect(h.rejections()).toHaveLength(0);
    expect(Object.keys(h.state.world.structures)[0]).toMatch(/^p2:/);
  });
});

describe('BuildSystem — bridges and landfill', () => {
  const wetTile = (h: SimHarness, land: number): { tx: number; ty: number; local: number } => {
    const local = waterOf(h.state.world.seed)[land]?.[0] ?? 0;
    const t = tileOf(land, local % LAND_TILE_SPAN, Math.floor(local / LAND_TILE_SPAN));
    return { ...t, local };
  };

  it('a bridge converts a water tile', () => {
    const h = sim();
    const land = STARTING_LAND + 1;
    own(h, land);
    const t = wetTile(h, land);
    fund(h, 'bridge');
    h.do({ t: 'BuildBridge', tx: t.tx, ty: t.ty });
    expect(h.rejections()).toHaveLength(0);
    expect(h.state.world.lands[land]?.bridged).toContain(t.local);
  });

  it('landfill converts a water tile', () => {
    const h = sim();
    const land = STARTING_LAND + 1;
    own(h, land);
    const t = wetTile(h, land);
    fund(h, 'landfill');
    h.do({ t: 'Landfill', tx: t.tx, ty: t.ty });
    expect(h.rejections()).toHaveLength(0);
    expect(h.state.world.lands[land]?.filled).toContain(t.local);
  });

  it('a converted tile stops being water, so land structures may stand on it', () => {
    const h = sim();
    const land = STARTING_LAND + 1;
    own(h, land);
    const t = wetTile(h, land);
    fund(h, 'landfill');
    fund(h, 'fence');
    h.do({ t: 'Landfill', tx: t.tx, ty: t.ty });
    h.do({ t: 'Build', def: 'fence', tx: t.tx, ty: t.ty });
    expect(h.rejections()).toHaveLength(0);
  });

  it('refuses to bridge dry land', () => {
    const h = sim();
    fund(h, 'bridge');
    const at = tileOf(STARTING_LAND, 4, 4);
    h.do({ t: 'BuildBridge', tx: at.tx, ty: at.ty });
    expect(reasons(h)).toEqual(['invalidPlacement']);
  });

  it('refuses to bridge on an unowned parcel', () => {
    const h = sim();
    const land = STARTING_LAND + 1;
    const t = wetTile(h, land);
    fund(h, 'bridge');
    h.do({ t: 'BuildBridge', tx: t.tx, ty: t.ty });
    expect(reasons(h)).toEqual(['notOwned']);
  });

  it('charges the bridge recipe and consumes nothing when short', () => {
    const h = sim();
    const land = STARTING_LAND + 1;
    own(h, land);
    const t = wetTile(h, land);
    h.giveItem('plank', 1);
    h.do({ t: 'BuildBridge', tx: t.tx, ty: t.ty });
    expect(reasons(h)).toEqual(['insufficientItems']);
    expect(h.countItem('plank')).toBe(1);
    expect(h.state.world.lands[land]?.bridged).toHaveLength(0);
  });

  it('records the conversion once, even if asked twice', () => {
    const h = sim();
    const land = STARTING_LAND + 1;
    own(h, land);
    const t = wetTile(h, land);
    fund(h, 'bridge', h.me, 2);
    h.do({ t: 'BuildBridge', tx: t.tx, ty: t.ty });
    h.do({ t: 'BuildBridge', tx: t.tx, ty: t.ty });
    // The second attempt sees a dry tile and is refused; the array stays a set.
    expect(h.state.world.lands[land]?.bridged).toEqual([t.local]);
  });

  it('rejects a tile outside the world', () => {
    const h = sim();
    fund(h, 'bridge');
    h.do({ t: 'BuildBridge', tx: 9999, ty: 9999 });
    expect(reasons(h)).toEqual(['outOfRange']);
  });
});

describe('BuildSystem — determinism', () => {
  it('two identical runs produce identical world state', () => {
    const run = (): string => {
      const h = simWith(createBuildSystem, { seed: 4242 });
      fund(h, 'furnace', h.me, 4);
      fund(h, 'torch', h.me, 4);
      for (let i = 0; i < 4; i++) {
        const at = tileOf(STARTING_LAND, i * 2, 2);
        h.send({ t: 'Build', def: 'furnace', tx: at.tx, ty: at.ty });
        h.tick(1);
      }
      h.store.txn('test:tick', (s) => {
        s.world.tick = asTick(100);
      });
      const out = JSON.stringify(h.state.world.structures);
      h.destroy();
      return out;
    };
    expect(run()).toBe(run());
  });
});
