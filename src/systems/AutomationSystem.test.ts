/**
 * AutomationSystem integration tests.
 *
 * The interesting ones here are not "does a fish trap produce fish" but the two
 * properties the design rests on:
 *
 *  - STAGGERING is fair. Over one full wheel every structure is consulted exactly
 *    once, and no single tick consults more than a small fraction of them. If
 *    staggering ever silently starved a bucket, throughput would depend on a
 *    structure's id — which is unfalsifiable from inside the game.
 *  - AURAS are cached and invalidated. A cached multiplier that never refreshes
 *    and a multiplier that recomputes every tick are both wrong; the tests assert
 *    the stale value persists until `auraDirty` is set, and changes after.
 *
 * Measurement trick used throughout: a resource node given absurd hp is a perfect
 * counter. `999 - node.hp` is the exact number of times the rod fired, with no RNG
 * anywhere in the observation.
 */

import { describe, expect, it } from 'vitest';
import { SimHarness, simWith, type SimOptions } from '../test/fixtures/SimHarness';
import { createAutomationSystem, staggerBucket, WHEEL_TICKS } from './AutomationSystem';
import { createBuildSystem } from './BuildSystem';
import { fillBuffer, lootTable, rollLoot, stepAutomation } from './automation/behaviors';
import { STRUCTURES } from '../data/structures';
import { BALANCE } from '../data/balance';
import { LAND_GRID_SIZE, LAND_TILE_SPAN, STARTING_LAND, TILE_SIZE, type NodeId, type StructureId } from '../data/ids';
import { asEntityId, asLandIndex, asPlayerNum, asTick } from '../core/types';
import type { AutomationBehavior } from '../data/schema/world';
import type { System } from '../core/System';

const tileOf = (lx: number, ly: number): { tx: number; ty: number } => ({
  tx: (STARTING_LAND % LAND_GRID_SIZE) * LAND_TILE_SPAN + lx,
  ty: Math.floor(STARTING_LAND / LAND_GRID_SIZE) * LAND_TILE_SPAN + ly,
});

function sim(opts: SimOptions = {}): SimHarness {
  return simWith(createAutomationSystem, opts);
}

interface PlaceOpts {
  readonly id?: string;
  readonly lx?: number;
  readonly ly?: number;
  readonly nuclear?: boolean;
}

function structure(h: SimHarness, def: StructureId, opts: PlaceOpts = {}): string {
  const id = opts.id ?? `p1:${def}`;
  const at = tileOf(opts.lx ?? 5, opts.ly ?? 5);
  h.store.txn('test:structure', (s) => {
    s.world.structures[id] = {
      id: asEntityId(id),
      def,
      tx: at.tx,
      ty: at.ty,
      land: asLandIndex(STARTING_LAND),
      builtBy: asPlayerNum(1),
      progress: 0,
      buffer: {},
      job: null,
      nuclear: opts.nuclear ?? false,
      auraDirty: true,
    };
  });
  return id;
}

function node(h: SimHarness, kind: NodeId, lx: number, ly: number, hp = 999, id = `n:${lx}:${ly}`): string {
  const at = tileOf(lx, ly);
  h.store.txn('test:node', (s) => {
    s.world.resources[id] = {
      id: asEntityId(id),
      node: kind,
      tx: at.tx,
      ty: at.ty,
      land: asLandIndex(STARTING_LAND),
      hp,
      respawnAt: asTick(0),
    };
  });
  return id;
}

function enemy(h: SimHarness, lx: number, ly: number, hp = 1000, id = `e:${lx}:${ly}`): string {
  const at = tileOf(lx, ly);
  h.store.txn('test:enemy', (s) => {
    s.world.enemies[id] = {
      id: asEntityId(id),
      def: 'slime',
      x: at.tx * TILE_SIZE + TILE_SIZE / 2,
      y: at.ty * TILE_SIZE + TILE_SIZE / 2,
      vx: 0,
      vy: 0,
      hp,
      land: asLandIndex(STARTING_LAND),
      ai: 'idle',
      target: null,
      nextAttackAt: asTick(0),
      phase: 0,
      fromWave: 0,
    };
  });
  return id;
}

function drop(h: SimHarness, lx: number, ly: number, n = 3, id = `d:${lx}:${ly}`): string {
  const at = tileOf(lx, ly);
  h.store.txn('test:drop', (s) => {
    s.world.drops[id] = {
      id: asEntityId(id),
      item: 'stone',
      n,
      x: at.tx * TILE_SIZE + TILE_SIZE / 2,
      y: at.ty * TILE_SIZE + TILE_SIZE / 2,
      expiresAt: asTick(999_999),
    };
  });
  return id;
}

function crop(h: SimHarness, lx: number, ly: number, id = `c:${lx}:${ly}`): string {
  const at = tileOf(lx, ly);
  h.store.txn('test:crop', (s) => {
    s.world.crops[id] = {
      id: asEntityId(id),
      seed: 'beet_seed',
      tx: at.tx,
      ty: at.ty,
      land: asLandIndex(STARTING_LAND),
      growth: 0,
      watered: false,
    };
  });
  return id;
}

/** A structure is credited nothing on its first visit, so one wheel seeds it. */
const seed = (h: SimHarness): void => {
  h.tick(WHEEL_TICKS);
};
const wheels = (h: SimHarness, n = 1): void => {
  h.tick(WHEEL_TICKS * n);
};

const hits = (h: SimHarness, nodeId: string, from = 999): number => from - (h.state.world.resources[nodeId]?.hp ?? from);
const buffered = (h: SimHarness, id: string): number => {
  const st = h.state.world.structures[id];
  if (st === undefined) return 0;
  let total = 0;
  for (const n of Object.values(st.buffer)) total += n ?? 0;
  return total;
};

// ---------------------------------------------------------------------------
// Pure behaviour maths
// ---------------------------------------------------------------------------

describe('behaviors — stepAutomation', () => {
  const gen: AutomationBehavior = { kind: 'generate', table: 'loot_fish_trap', periodTicks: 100 };

  it('owes nothing before a period has elapsed', () => {
    const r = stepAutomation(gen, { progress: 0, dTicks: 40, rate: 1, yieldMul: 1 });
    expect(r.times).toBe(0);
    expect(r.progress).toBe(40);
    expect(r.effect.kind).toBe('idle');
  });

  it('owes every completed period, not just one', () => {
    const r = stepAutomation(gen, { progress: 0, dTicks: 450, rate: 1, yieldMul: 1 });
    expect(r.times).toBe(4);
    expect(r.progress).toBe(50);
  });

  it('carries leftover progress so throughput does not drift', () => {
    let progress = 0;
    let total = 0;
    for (let i = 0; i < 10; i++) {
      const r = stepAutomation(gen, { progress, dTicks: 75, rate: 1, yieldMul: 1 });
      progress = r.progress;
      total += r.times;
    }
    // 750 ticks of a 100-tick period is exactly 7 completions, never 6 or 8.
    expect(total).toBe(7);
  });

  it('scales completions by rate', () => {
    const a = stepAutomation(gen, { progress: 0, dTicks: 400, rate: 1, yieldMul: 1 });
    const b = stepAutomation(gen, { progress: 0, dTicks: 400, rate: 2, yieldMul: 1 });
    expect(b.times).toBe(a.times * 2);
  });

  it('is idle for a non-positive period rather than minting infinite output', () => {
    const broken: AutomationBehavior = { kind: 'generate', table: 'x', periodTicks: 0 };
    expect(stepAutomation(broken, { progress: 0, dTicks: 1000, rate: 1, yieldMul: 1 }).times).toBe(0);
  });

  it('resolves all seven behaviour kinds to their own effect', () => {
    const env = { progress: 0, dTicks: 10_000, rate: 1, yieldMul: 1 };
    const cases: readonly [AutomationBehavior, string][] = [
      [{ kind: 'harvestNodes', nodes: ['rock'], radius: 3, periodTicks: 10 }, 'harvestNodes'],
      [{ kind: 'generate', table: 'loot_fish_trap', periodTicks: 10 }, 'produce'],
      [{ kind: 'spawnNodes', nodes: ['rock'], radius: 3, periodTicks: 10, maxNodes: 4 }, 'spawnNodes'],
      [{ kind: 'attack', damage: 5, radius: 3, periodTicks: 10, element: 'physical' }, 'attack'],
      [{ kind: 'collect', radius: 3, periodTicks: 10 }, 'collect'],
      [{ kind: 'coins', perPeriod: 10, periodTicks: 10 }, 'coins'],
      [{ kind: 'water', radius: 3, periodTicks: 10 }, 'water'],
    ];
    for (const [behavior, kind] of cases) {
      expect(stepAutomation(behavior, env).effect.kind).toBe(kind);
    }
  });

  it('scales coin output by yield but never attack damage', () => {
    const coins = stepAutomation({ kind: 'coins', perPeriod: 10, periodTicks: 10 }, { progress: 0, dTicks: 10, rate: 1, yieldMul: 3 });
    expect(coins.effect).toMatchObject({ kind: 'coins', amount: 30 });
    const atk = stepAutomation(
      { kind: 'attack', damage: 10, radius: 1, periodTicks: 10, element: 'physical' },
      { progress: 0, dTicks: 10, rate: 1, yieldMul: 3 },
    );
    expect(atk.effect).toMatchObject({ kind: 'attack', damage: 10 });
  });
});

describe('behaviors — buffers and loot', () => {
  it('a full buffer stalls rather than deleting the surplus', () => {
    const r = fillBuffer({ stone: 98 }, [{ item: 'stone', n: 10 }], 100);
    expect(r.accepted).toEqual([{ item: 'stone', n: 2 }]);
    expect(r.stalled).toEqual([{ item: 'stone', n: 8 }]);
  });

  it('an absent cap means unlimited', () => {
    const r = fillBuffer({ stone: 10_000 }, [{ item: 'stone', n: 5 }], undefined);
    expect(r.stalled).toHaveLength(0);
  });

  it('resolves every loot table the structure table names', () => {
    for (const id of Object.keys(STRUCTURES).sort()) {
      const behavior = STRUCTURES[id as StructureId].automation;
      if (behavior?.kind !== 'generate') continue;
      expect(lootTable(behavior.table), `unresolved loot table for ${id}`).toBeDefined();
    }
  });

  it('never yields two entries from one oneOf group', () => {
    const table = {
      id: 'g',
      rolls: 1,
      entries: [
        { item: 'ruby' as const, min: 1, max: 1, chance: 0.5, oneOf: 'gem' },
        { item: 'emerald' as const, min: 1, max: 1, chance: 0.5, oneOf: 'gem' },
      ],
    };
    for (let i = 0; i < 200; i++) {
      const rolled = rollLoot(table, () => (i % 17) / 17);
      expect(rolled.length).toBeLessThanOrEqual(1);
    }
  });

  it('yield multiplier raises both chance and quantity', () => {
    const table = { id: 't', rolls: 1, entries: [{ item: 'stone' as const, min: 2, max: 2, chance: 0.5 }] };
    const half = () => 0.6;
    expect(rollLoot(table, half, 1)).toHaveLength(0);
    const boosted = rollLoot(table, half, 1.5);
    expect(boosted).toHaveLength(1);
    expect(boosted[0]?.n).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// Staggering
// ---------------------------------------------------------------------------

describe('AutomationSystem — staggering', () => {
  it('buckets deterministically from the id, not from an iteration index', () => {
    expect(staggerBucket('p1:7')).toBe(staggerBucket('p1:7'));
    const seen = new Set<number>();
    for (let i = 0; i < 500; i++) seen.add(staggerBucket(`p1:${i}`));
    // Every bucket reachable; a hash that clumped would starve some structures.
    expect(seen.size).toBe(BALANCE.production.staggerBuckets);
  });

  it('spreads 500 ids across buckets without any bucket taking a quarter of them', () => {
    const counts = new Array<number>(BALANCE.production.staggerBuckets).fill(0);
    for (let i = 0; i < 500; i++) {
      const b = staggerBucket(`p1:${i}`);
      counts[b] = (counts[b] ?? 0) + 1;
    }
    expect(Math.max(...counts)).toBeLessThan(125);
    expect(Math.min(...counts)).toBeGreaterThan(0);
  });

  it('over one wheel every structure ticks the same number of times, and only ~1/30 in any single tick', () => {
    const h = sim();
    const total = 60;
    for (let i = 0; i < total; i++) {
      structure(h, 'sprinkler', { id: `p1:${i}`, lx: i % 12, ly: Math.floor(i / 12) });
    }
    const system = h.registry.get('AutomationSystem') as System;

    const visitsPerStructure = new Map<string, number>();
    const perTick: number[] = [];
    let previous = new Map<string, number>();

    for (let t = 0; t < WHEEL_TICKS; t++) {
      h.tick(1);
      const snapshot = system.serialize?.() as { lastSeen: Record<string, number> };
      const now = new Map(Object.entries(snapshot.lastSeen));
      let touched = 0;
      for (const [id, at] of now) {
        if (previous.get(id) !== at) {
          touched++;
          visitsPerStructure.set(id, (visitsPerStructure.get(id) ?? 0) + 1);
        }
      }
      perTick.push(touched);
      previous = now;
    }

    expect(visitsPerStructure.size).toBe(total);
    // Every structure exactly once over the wheel: no starvation, no favouritism.
    expect([...visitsPerStructure.values()].every((v) => v === 1)).toBe(true);
    // And the work is genuinely spread: the busiest tick handles a small slice.
    expect(Math.max(...perTick)).toBeLessThanOrEqual(Math.ceil(total / 4));
    expect(perTick.filter((n) => n > 0).length).toBeGreaterThanOrEqual(15);
  });

  it('credits nothing on a structure’s first visit, so a fresh build cannot bank a wheel', () => {
    const h = sim();
    const rod = structure(h, 'mining_rod');
    const rock = node(h, 'iron_rock', 6, 5);
    seed(h);
    expect(hits(h, rock)).toBe(0);
    expect(buffered(h, rod)).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// The seven behaviours, end to end
// ---------------------------------------------------------------------------

describe('AutomationSystem — behaviours in the world', () => {
  it('harvestNodes: a mining rod strikes matching nodes in range', () => {
    const h = sim();
    structure(h, 'mining_rod');
    const rock = node(h, 'iron_rock', 6, 5);
    seed(h);
    wheels(h, 1);
    const period = BALANCE.production.automationBasePeriodTicks;
    expect(hits(h, rock)).toBe(Math.floor(WHEEL_TICKS / period));
  });

  it('harvestNodes: respects the declared node list — a rod ignores trees', () => {
    const h = sim();
    structure(h, 'mining_rod');
    const tree = node(h, 'tree', 6, 5);
    seed(h);
    wheels(h, 2);
    expect(hits(h, tree)).toBe(0);
  });

  it('harvestNodes: respects the radius', () => {
    const h = sim();
    structure(h, 'mining_rod', { lx: 1, ly: 1 });
    const near = node(h, 'iron_rock', 3, 1);
    const far = node(h, 'iron_rock', 10, 10);
    seed(h);
    wheels(h, 1);
    expect(hits(h, near)).toBeGreaterThan(0);
    expect(hits(h, far)).toBe(0);
  });

  it('harvestNodes: depleting a node buffers its drops and schedules a respawn', () => {
    const h = sim();
    const rod = structure(h, 'mining_rod');
    const rock = node(h, 'iron_rock', 6, 5, 1);
    seed(h);
    wheels(h, 1);
    expect(buffered(h, rod)).toBeGreaterThan(0);
    expect(h.emitted('StructureProduced').length).toBeGreaterThan(0);
    expect(h.state.world.resources[rock]?.respawnAt).toBeGreaterThan(0);
  });

  it('generate: a fish trap fills its buffer from its loot table', () => {
    const h = sim();
    const trap = structure(h, 'fish_trap');
    seed(h);
    wheels(h, 3);
    expect(buffered(h, trap)).toBeGreaterThan(0);
  });

  it('spawnNodes: a quarry plants new nodes, up to its local cap', () => {
    const h = sim();
    structure(h, 'quarry', { lx: 6, ly: 6 });
    seed(h);
    wheels(h, 12);
    const spawned = Object.values(h.state.world.resources);
    expect(spawned.length).toBeGreaterThan(0);
    const behavior = STRUCTURES.quarry.automation;
    const cap = behavior?.kind === 'spawnNodes' ? behavior.maxNodes : 0;
    expect(spawned.length).toBeLessThanOrEqual(cap);
    for (const n of spawned) expect(['rock', 'iron_rock', 'coal_rock']).toContain(n.node);
  });

  it('attack: a ballista damages a hostile in range', () => {
    const h = sim();
    structure(h, 'ballista');
    const target = enemy(h, 6, 5);
    seed(h);
    wheels(h, 1);
    expect(h.state.world.enemies[target]?.hp).toBeLessThan(1000);
    expect(h.emitted('EnemyDamaged').length).toBeGreaterThan(0);
  });

  it('attack: kills and removes an enemy it finishes', () => {
    const h = sim();
    structure(h, 'ballista');
    const target = enemy(h, 6, 5, 10);
    seed(h);
    wheels(h, 1);
    expect(h.state.world.enemies[target]).toBeUndefined();
    expect(h.last('EnemyKilled')?.enemy).toBe(target);
  });

  it('attack: hits hostiles only — players and structures are untouched', () => {
    const h = sim();
    structure(h, 'ballista');
    structure(h, 'furnace', { id: 'p1:furnace', lx: 6, ly: 5 });
    const before = h.state.players[h.me]?.health;
    h.store.txn('test:stand', (s) => {
      const p = s.players[h.me];
      const at = tileOf(6, 5);
      if (p !== undefined) {
        p.x = at.tx * TILE_SIZE;
        p.y = at.ty * TILE_SIZE;
      }
    });
    seed(h);
    wheels(h, 2);
    expect(h.state.players[h.me]?.health).toBe(before);
    expect(h.state.world.structures['p1:furnace']).toBeDefined();
    expect(h.emitted('EnemyDamaged')).toHaveLength(0);
  });

  it('attack: ignores an enemy outside the radius', () => {
    const h = sim();
    structure(h, 'spike_trap', { lx: 1, ly: 1 });
    const far = enemy(h, 8, 8);
    seed(h);
    wheels(h, 2);
    expect(h.state.world.enemies[far]?.hp).toBe(1000);
  });

  it('collect: a droid vacuums drops in range and leaves those outside it', () => {
    const h = sim();
    const droid = structure(h, 'droid', { lx: 5, ly: 5 });
    const near = drop(h, 7, 5);
    const far = drop(h, 5, 11 + 12);
    seed(h);
    wheels(h, 1);
    expect(h.state.world.drops[near]).toBeUndefined();
    expect(buffered(h, droid)).toBe(3);
    expect(h.state.world.drops[far]).toBeDefined();
  });

  it('coins: a bank credits the seat that built it', () => {
    const h = sim();
    structure(h, 'bank');
    seed(h);
    wheels(h, 3);
    expect(h.state.players[h.me]?.coins).toBeGreaterThan(0);
    expect(h.last('CoinsChanged')?.delta).toBeGreaterThan(0);
  });

  it('water: a sprinkler waters crops in range only', () => {
    const h = sim();
    structure(h, 'sprinkler', { lx: 5, ly: 5 });
    const near = crop(h, 6, 6);
    const far = crop(h, 11, 11);
    seed(h);
    wheels(h, 2);
    expect(h.state.world.crops[near]?.watered).toBe(true);
    expect(h.state.world.crops[far]?.watered).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Nuclear and buffers
// ---------------------------------------------------------------------------

describe('AutomationSystem — nuclear and buffers', () => {
  it('nuclear machinery doubles production exactly', () => {
    const run = (nuclear: boolean): number => {
      const h = sim();
      structure(h, 'mining_rod', { nuclear });
      const rock = node(h, 'iron_rock', 6, 5);
      seed(h);
      wheels(h, 1);
      const n = hits(h, rock);
      h.destroy();
      return n;
    };
    expect(run(true)).toBe(run(false) * BALANCE.production.nuclearMultiplier);
  });

  it('a full buffer stalls rather than deleting output', () => {
    const h = sim();
    const trap = structure(h, 'fish_trap');
    const cap = STRUCTURES.fish_trap.bufferCap ?? 0;
    h.store.txn('test:full', (s) => {
      const st = s.world.structures[trap];
      if (st !== undefined) st.buffer = { fish: cap };
    });
    seed(h);
    wheels(h, 4);
    // Still exactly full: nothing was added, and nothing was silently dropped.
    expect(buffered(h, trap)).toBe(cap);
    expect(h.state.world.structures[trap]?.buffer.fish).toBe(cap);
  });

  it('a stalled structure resumes once the buffer is drained', () => {
    const h = sim();
    const trap = structure(h, 'fish_trap');
    const cap = STRUCTURES.fish_trap.bufferCap ?? 0;
    h.store.txn('test:full', (s) => {
      const st = s.world.structures[trap];
      if (st !== undefined) st.buffer = { fish: cap };
    });
    seed(h);
    wheels(h, 2);
    h.store.txn('test:drain', (s) => {
      const st = s.world.structures[trap];
      if (st !== undefined) st.buffer = {};
    });
    wheels(h, 3);
    expect(buffered(h, trap)).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// Auras
// ---------------------------------------------------------------------------

describe('AutomationSystem — auras', () => {
  const rodHitsWith = (build: (h: SimHarness) => void): number => {
    const h = sim();
    structure(h, 'mining_rod', { lx: 5, ly: 5 });
    const rock = node(h, 'iron_rock', 6, 5);
    build(h);
    seed(h);
    wheels(h, 1);
    const n = hits(h, rock);
    h.destroy();
    return n;
  };

  it('a power plant raises structureSpeed for structures it affects', () => {
    const alone = rodHitsWith(() => undefined);
    const boosted = rodHitsWith((h) => {
      structure(h, 'power_plant', { id: 'p1:plant', lx: 7, ly: 5 });
    });
    expect(boosted).toBeGreaterThan(alone);
  });

  it('a power plant does not affect a structure outside its `affects` list', () => {
    const coinsWith = (plant: boolean): number => {
      const h = sim();
      structure(h, 'bank', { lx: 5, ly: 5 });
      if (plant) structure(h, 'power_plant', { id: 'p1:plant', lx: 6, ly: 5 });
      seed(h);
      wheels(h, 4);
      const c = h.state.players[h.me]?.coins ?? 0;
      h.destroy();
      return c;
    };
    // The bank is absent from POWER_PLANT_AURA.affects, so its rate must not move.
    expect(coinsWith(true)).toBe(coinsWith(false));
  });

  it('a power plant out of range has no effect', () => {
    const alone = rodHitsWith(() => undefined);
    const distant = rodHitsWith((h) => {
      structure(h, 'power_plant', { id: 'p1:plant', lx: 5, ly: 5 + 40 });
    });
    expect(distant).toBe(alone);
  });

  it('a lighthouse raises automation yield', () => {
    const produced = (lighthouse: boolean): number => {
      const h = sim({ seed: 777 });
      const rod = structure(h, 'mining_rod', { lx: 5, ly: 5 });
      if (lighthouse) structure(h, 'lighthouse', { id: 'p1:light', lx: 7, ly: 5 });
      for (let i = 0; i < 6; i++) node(h, 'iron_rock', 4 + (i % 3), 4 + Math.floor(i / 3), 1, `n:${i}`);
      seed(h);
      let total = 0;
      for (let w = 0; w < 30; w++) {
        wheels(h, 1);
        total += buffered(h, rod);
        h.store.txn('test:drain', (s) => {
          const st = s.world.structures[rod];
          if (st !== undefined) st.buffer = {};
          // Reset the rocks so there is always something to mine.
          for (const key of Object.keys(s.world.resources)) {
            const n = s.world.resources[key];
            if (n !== undefined) {
              n.hp = 1;
              n.respawnAt = asTick(0);
            }
          }
        });
      }
      h.destroy();
      return total;
    };
    // The Lighthouse pushes drop rates, not speed, so the same number of swings
    // must yield strictly more.
    expect(produced(true)).toBeGreaterThan(produced(false));
  });

  it('caches the aura: a stale multiplier persists until auraDirty is set', () => {
    const h = sim();
    const rod = structure(h, 'mining_rod', { lx: 5, ly: 5 });
    structure(h, 'power_plant', { id: 'p1:plant', lx: 7, ly: 5 });
    const rock = node(h, 'iron_rock', 6, 5);
    const resetRock = (): void => {
      h.store.txn('test:reset', (s) => {
        const n = s.world.resources[rock];
        if (n !== undefined) n.hp = 999;
      });
    };

    seed(h);
    // Two things make a single-wheel comparison the wrong instrument here.
    //
    // The rod is born `auraDirty`, so its FIRST visit is the one that computes
    // the aura and runs at the pre-aura rate. And `step()` carries fractional
    // progress in [0, periodTicks), so any two adjacent wheels can legitimately
    // differ by one completion purely from where the remainder happens to land.
    // Measuring a multi-wheel total absorbs both.
    const SAMPLE = 6;
    wheels(h, 1);
    resetRock();
    wheels(h, SAMPLE);
    const boosted = hits(h, rock);
    expect(boosted).toBeGreaterThan(0);

    // Remove the plant WITHOUT dirtying the rod, exactly as a buggy caller would.
    // The cached multiplier must persist: that is the whole point of the cache,
    // and it is why BuildSystem invalidating on demolish is load-bearing rather
    // than belt-and-braces.
    h.store.txn('test:remove', (s) => {
      delete s.world.structures['p1:plant'];
      const st = s.world.structures[rod];
      if (st !== undefined) st.auraDirty = false;
    });
    resetRock();
    wheels(h, SAMPLE);
    expect(hits(h, rock)).toBe(boosted);
  });

  it('recomputes the aura when auraDirty is set after a neighbour is demolished', () => {
    const h = new SimHarness({ systems: [createBuildSystem, createAutomationSystem] });
    structure(h, 'mining_rod', { lx: 5, ly: 5 });
    const plant = structure(h, 'power_plant', { id: 'p1:plant', lx: 7, ly: 5 });
    const rock = node(h, 'iron_rock', 6, 5);
    seed(h);
    wheels(h, 1);
    const boosted = hits(h, rock);

    // BuildSystem is the real invalidator: demolishing flags every neighbour.
    //
    // The flag is NOT observable after a full tick, and that is correct rather
    // than a gap: BuildSystem precedes AutomationSystem in TICK_ORDER, so the
    // flag is raised and consumed inside the same tick. Asserting it here would
    // be asserting that invalidation is *slow*. A BuildSystem-only harness below
    // pins the flag itself; what matters here is the observable consequence.
    h.do({ t: 'Demolish', structure: asEntityId(plant) });
    h.store.txn('test:reset', (s) => {
      const n = s.world.resources[rock];
      if (n !== undefined) n.hp = 999;
    });
    wheels(h, 1);
    expect(hits(h, rock)).toBeLessThan(boosted);
  });

  it('BuildSystem raises auraDirty on neighbours when a structure is demolished', () => {
    // BuildSystem alone, so nothing consumes the flag before it is inspected.
    const h = new SimHarness({ systems: [createBuildSystem] });
    const rod = structure(h, 'mining_rod', { lx: 5, ly: 5 });
    const plant = structure(h, 'power_plant', { id: 'p1:plant', lx: 7, ly: 5 });
    h.store.txn('test:clean', (s) => {
      const st = s.world.structures[rod];
      if (st !== undefined) st.auraDirty = false;
    });

    h.do({ t: 'Demolish', structure: asEntityId(plant) });
    expect(h.state.world.structures[rod]?.auraDirty).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Determinism
// ---------------------------------------------------------------------------

describe('AutomationSystem — determinism', () => {
  it('1000 ticks of mixed automation produce identical state from the same seed', () => {
    const run = (): string => {
      const h = sim({ seed: 31337 });
      structure(h, 'mining_rod', { id: 'p1:rod', lx: 4, ly: 4 });
      structure(h, 'fish_trap', { id: 'p1:trap', lx: 6, ly: 4 });
      structure(h, 'quarry', { id: 'p1:quarry', lx: 8, ly: 8 });
      structure(h, 'bank', { id: 'p1:bank', lx: 2, ly: 2 });
      structure(h, 'droid', { id: 'p1:droid', lx: 3, ly: 7 });
      node(h, 'iron_rock', 5, 4, 40);
      node(h, 'rock', 3, 4, 40);
      drop(h, 4, 7);
      h.tick(1000);
      const out = JSON.stringify({
        structures: h.state.world.structures,
        resources: h.state.world.resources,
        drops: h.state.world.drops,
        coins: h.state.players[h.me]?.coins,
      });
      h.destroy();
      return out;
    };
    expect(run()).toBe(run());
  });

  it('produces nothing at all on a non-host peer', () => {
    const h = sim({ isHost: false });
    const rod = structure(h, 'mining_rod');
    const rock = node(h, 'iron_rock', 6, 5);
    h.tick(WHEEL_TICKS * 3);
    expect(hits(h, rock)).toBe(0);
    expect(buffered(h, rod)).toBe(0);
  });

  it('survives a host migration without granting a free wheel of catch-up', () => {
    const h = sim();
    const rod = structure(h, 'mining_rod');
    const rock = node(h, 'iron_rock', 6, 5);
    seed(h);
    wheels(h, 1);
    const before = hits(h, rock);

    const system = h.registry.get('AutomationSystem') as System;
    const snapshot = system.serialize?.();
    system.deserialize?.(snapshot ?? null);
    wheels(h, 1);
    // One more wheel of work, not two: the restored `lastSeen` prevents a burst.
    expect(hits(h, rock)).toBe(before * 2);
    expect(buffered(h, rod)).toBeGreaterThanOrEqual(0);
  });
});
