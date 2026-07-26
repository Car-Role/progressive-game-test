/**
 * HarvestSystem + dropRoll.
 *
 * The two tests that justify the whole file are the `oneOf` exclusivity sweep
 * (a rock must never yield two gems, asserted over 5000 rolls rather than
 * argued) and the archaeology pity guarantee (a hard grant at `pityAt`, plus a
 * Monte-Carlo over 2000 simulated players asserting 100% acquisition). The
 * second is the headline fix of this build, and it is only worth claiming if it
 * is measured through the system that implements it.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { SimHarness } from '../test/fixtures/SimHarness';
import { createHarvestSystem } from './HarvestSystem';
import { NEUTRAL_YIELD, isArchaeologyItem, rollDrops, type DropYieldStats } from './harvest/dropRoll';
import { setDefLookup, type DefLookup } from './effects/aggregate';
import { NODES } from '../data/nodes';
import { ARCHAEOLOGY, archaeologyChance } from '../data/museum';
import { SKILLS } from '../data/skills';
import { TOOLS } from '../data/tools';
import { ACCESSORIES } from '../data/accessories';
import { BALANCE } from '../data/balance';
import { TILE_SIZE } from '../data/ids/world';
import type { ItemId, NodeId } from '../data/ids';
import type { Condition } from '../data/schema/effects';
import { Rng } from '../core/Rng';
import { asEntityId, asLandIndex, asTick, type EntityId } from '../core/types';
import { landAt } from '../world/worldgen';

// ---------------------------------------------------------------------------
// Fixture plumbing
// ---------------------------------------------------------------------------

type GearDef = (typeof TOOLS)[keyof typeof TOOLS];
type AccDef = (typeof ACCESSORIES)[keyof typeof ACCESSORIES];

/**
 * Install the REAL content tables behind `aggregate`'s def lookup.
 *
 * Without this the aggregator sees no modifiers at all, and a test asserting
 * that a Void Pickaxe's thrift perk cuts energy cost would silently be testing
 * the neutral case.
 */
function installRealLookup(): void {
  const tools = TOOLS as Record<string, GearDef | undefined>;
  const accessories = ACCESSORIES as Record<string, AccDef | undefined>;
  const lookup: DefLookup = {
    skill: (id) => SKILLS[id],
    tool: (id) => {
      const def = tools[id];
      if (def === undefined) return undefined;
      return { chain: def.chain, tier: def.tier, perks: def.perks.flatMap((p) => p.mods) };
    },
    accessory: (id) => {
      const def = accessories[id];
      if (def === undefined) return undefined;
      return { mods: def.mods, when: def.when, setWith: def.setWith, setBonus: def.setBonus };
    },
  };
  setDefLookup(lookup);
}

let idCounter = 0;

function sim(seed = 4242): SimHarness {
  return new SimHarness({ seed, systems: [createHarvestSystem] });
}

/** Tile the default spawn stands on, so a node placed there is in reach. */
function playerTile(h: SimHarness): { tx: number; ty: number } {
  const p = h.state.players[h.me];
  if (p === undefined) throw new Error('no player');
  return { tx: Math.floor(p.x / TILE_SIZE), ty: Math.floor(p.y / TILE_SIZE) };
}

interface PlaceOpts {
  tx?: number;
  ty?: number;
  hp?: number;
}

function placeNode(h: SimHarness, node: NodeId, opts: PlaceOpts = {}): EntityId {
  const here = playerTile(h);
  const tx = opts.tx ?? here.tx;
  const ty = opts.ty ?? here.ty;
  const id = asEntityId(`p1:test-node-${++idCounter}`);
  h.store.txn('test:placeNode', (s) => {
    s.world.resources[id] = {
      id,
      node,
      tx,
      ty,
      land: asLandIndex(landAt(tx * TILE_SIZE, ty * TILE_SIZE)),
      hp: opts.hp ?? NODES[node].hp,
      respawnAt: asTick(0),
    };
  });
  return id;
}

function player(h: SimHarness) {
  const p = h.state.players[h.me];
  if (p === undefined) throw new Error('no player');
  return p;
}

/** Harvest until the node breaks, with a hard bound so a bug cannot hang. */
function breakNode(h: SimHarness, node: EntityId, limit = 40): number {
  for (let i = 1; i <= limit; i++) {
    h.do({ t: 'Harvest', node });
    const n = h.state.world.resources[node];
    if (n === undefined || n.hp <= 0) return i;
    player(h).energy = 100;
  }
  throw new Error('node never broke');
}

const NO_SKILLS: (c: Condition) => boolean = () => false;
const HAS_GEOLOGY: (c: Condition) => boolean = (c) => c.c === 'hasSkill' && c.skill === 'geology';

function withStats(over: Partial<DropYieldStats>): DropYieldStats {
  return { ...NEUTRAL_YIELD, ...over };
}

const GEM_IDS: readonly ItemId[] = ['ruby', 'emerald', 'topaz', 'amethyst'];

beforeEach(() => {
  installRealLookup();
  idCounter = 0;
});

// ---------------------------------------------------------------------------
// Harvest — the happy path and its refusals
// ---------------------------------------------------------------------------

describe('HarvestSystem / Harvest', () => {
  it('hits a node, spends energy and reports hp left', () => {
    const h = sim();
    const node = placeNode(h, 'rock');
    const before = player(h).energy;

    h.do({ t: 'Harvest', node });

    const hits = h.emitted('NodeHit');
    expect(hits).toHaveLength(1);
    expect(hits[0]?.node).toBe(node);
    expect(player(h).energy).toBeLessThan(before);
    expect(h.rejections()).toHaveLength(0);
  });

  it('breaks a node after several hits and emits NodeBroken exactly once', () => {
    const h = sim();
    const node = placeNode(h, 'rock');

    const hits = breakNode(h, node);

    expect(hits).toBeGreaterThan(1);
    expect(h.emitted('NodeHit')).toHaveLength(hits);
    expect(h.emitted('NodeBroken')).toHaveLength(1);
  });

  it('yields the guaranteed drop into the inventory', () => {
    const h = sim();
    const node = placeNode(h, 'rock');
    breakNode(h, node);
    expect(h.countItem('stone')).toBeGreaterThanOrEqual(2);
    expect(h.emitted('ItemGained').length).toBeGreaterThan(0);
  });

  it('awards xp and emits XpGained on depletion', () => {
    const h = sim();
    const node = placeNode(h, 'tree');
    breakNode(h, node);
    expect(player(h).xp).toBeGreaterThanOrEqual(NODES.tree.xp);
    expect(h.emitted('XpGained')).toHaveLength(1);
  });

  it('increments nodesHarvested plus the tool-specific counter', () => {
    const h = sim();
    breakNode(h, placeNode(h, 'tree'));
    breakNode(h, placeNode(h, 'rock'));
    const p = player(h);
    expect(p.stats.nodesHarvested).toBe(2);
    expect(p.stats.treesChopped).toBe(1);
    expect(p.stats.rocksMined).toBe(1);
  });

  it('rejects a tool from the wrong chain with toolTierTooLow', () => {
    const h = sim();
    const node = placeNode(h, 'rock');
    h.store.txn('test:wrongTool', () => {
      player(h).gear.pickaxe = 'axe_basic';
    });

    h.do({ t: 'Harvest', node });

    expect(h.rejections().map((r) => r.reason)).toEqual(['toolTierTooLow']);
  });

  it('rejects a tool whose power is below the node tier', () => {
    const h = sim();
    // gold_rock is tier 2; pickaxe_basic is power 1.
    const node = placeNode(h, 'gold_rock');
    h.do({ t: 'Harvest', node });
    expect(h.rejections().map((r) => r.reason)).toEqual(['toolTierTooLow']);
  });

  it('rejects harvesting with no tool equipped at all', () => {
    const h = sim();
    const node = placeNode(h, 'rock');
    h.store.txn('test:bare', () => {
      delete player(h).gear.pickaxe;
    });
    h.do({ t: 'Harvest', node });
    expect(h.rejections().map((r) => r.reason)).toEqual(['toolTierTooLow']);
  });

  it('needs no tool for a hands node, even a high-tier one', () => {
    const h = sim();
    h.store.txn('test:bare', () => {
      player(h).gear = {};
    });
    // Tier 5, harvested by hand: the tier gate must not apply to hands nodes or
    // the Void Rose would be unreachable forever.
    breakNode(h, placeNode(h, 'void_rose_patch'));
    expect(h.countItem('void_rose')).toBeGreaterThanOrEqual(1);
  });

  it('rejects a node out of interact range', () => {
    const h = sim();
    const here = playerTile(h);
    const node = placeNode(h, 'rock', { tx: here.tx + 20, ty: here.ty });
    h.do({ t: 'Harvest', node });
    expect(h.rejections().map((r) => r.reason)).toEqual(['outOfRange']);
  });

  it('rejects when the player cannot pay the energy', () => {
    const h = sim();
    const node = placeNode(h, 'rock');
    h.store.txn('test:drain', () => {
      player(h).energy = 0;
    });
    h.do({ t: 'Harvest', node });
    expect(h.rejections().map((r) => r.reason)).toEqual(['insufficientEnergy']);
  });

  it('rejects an already depleted node', () => {
    const h = sim();
    const node = placeNode(h, 'rock', { hp: 0 });
    h.do({ t: 'Harvest', node });
    expect(h.rejections().map((r) => r.reason)).toEqual(['alreadyDepleted']);
  });

  it('rejects an unknown node id', () => {
    const h = sim();
    h.do({ t: 'Harvest', node: asEntityId('p1:nope') });
    expect(h.rejections().map((r) => r.reason)).toEqual(['notFound']);
  });

  it('refuses to resolve gathering on a non-host peer', () => {
    const h = new SimHarness({ isHost: false, systems: [createHarvestSystem] });
    const node = placeNode(h, 'rock');
    h.do({ t: 'Harvest', node });
    expect(h.rejections().map((r) => r.reason)).toEqual(['notHost']);
    expect(h.state.world.resources[node]?.hp).toBe(NODES.rock.hp);
  });

  it('respawns a depleted node when its timer elapses', () => {
    const h = sim();
    const node = placeNode(h, 'bush');
    breakNode(h, node);
    expect(h.state.world.resources[node]?.hp).toBe(0);

    h.store.txn('test:hurryRespawn', (s) => {
      const n = s.world.resources[node];
      if (n !== undefined) n.respawnAt = s.world.tick;
    });
    h.tick(1);

    expect(h.emitted('NodeRespawned')).toHaveLength(1);
    expect(h.state.world.resources[node]?.hp).toBe(NODES.bush.hp);
  });

  it('scales energy cost by the gatherEnergyCost stat', () => {
    const h = sim();
    h.store.txn('test:voidPick', () => {
      // The Void Pickaxe's thrift perk is -0.2, i.e. a 0.8x multiplier.
      player(h).gear.pickaxe = 'pickaxe_void';
      player(h).energy = 100;
    });
    const node = placeNode(h, 'rock');

    h.do({ t: 'Harvest', node });

    expect(player(h).energy).toBeCloseTo(100 - NODES.rock.energy * 0.8, 5);
  });

  it('puts drops that do not fit on the ground rather than deleting them', () => {
    const h = sim();
    h.store.txn('test:fillBag', () => {
      const p = player(h);
      p.inventory = p.inventory.map(() => ({ item: 'gold_ore' as ItemId, n: 1 }));
    });
    const node = placeNode(h, 'rock');

    breakNode(h, node);

    expect(h.countItem('stone')).toBe(0);
    const spilled = Object.values(h.state.world.drops).filter((d) => d.item === 'stone');
    expect(spilled.length).toBe(1);
    expect(spilled[0]?.n).toBeGreaterThanOrEqual(2);
  });

  it('is deterministic for a fixed seed', () => {
    const run = (): Record<string, number> => {
      const h = sim(999);
      breakNode(h, placeNode(h, 'iron_rock'));
      const out: Record<string, number> = {};
      for (const slot of player(h).inventory) {
        if (slot !== null) out[slot.item] = (out[slot.item] ?? 0) + slot.n;
      }
      return out;
    };
    expect(run()).toEqual(run());
  });
});

// ---------------------------------------------------------------------------
// dropRoll — the pure guarantees
// ---------------------------------------------------------------------------

describe('dropRoll', () => {
  it('never yields two gems from one rock over 5000 rolls', () => {
    const rng = new Rng(7);
    let anyGem = 0;
    for (let i = 0; i < 5000; i++) {
      const drops = rollDrops(NODES.rock, NEUTRAL_YIELD, rng, NO_SKILLS);
      const gems = drops.filter((d) => GEM_IDS.includes(d.item));
      expect(gems.length).toBeLessThanOrEqual(1);
      for (const g of gems) expect(g.n).toBe(1);
      anyGem += gems.length;
    }
    // A 2.4% group over 5000 rolls: the test is worthless if it never fired.
    expect(anyGem).toBeGreaterThan(50);
  });

  it('still yields at most one gem when gemChance is boosted hard', () => {
    const rng = new Rng(11);
    let hits = 0;
    for (let i = 0; i < 5000; i++) {
      const drops = rollDrops(NODES.mithril_rock, withStats({ gemChance: 0.6 }), rng, NO_SKILLS);
      const gems = drops.filter((d) => GEM_IDS.includes(d.item));
      expect(gems.length).toBeLessThanOrEqual(1);
      hits += gems.length;
    }
    // The bonus lifts the group total, so it should now fire most of the time.
    expect(hits).toBeGreaterThan(2000);
  });

  it('drops coal from ore rock only for a player with Geology', () => {
    const without = new Rng(3);
    let coalWithout = 0;
    for (let i = 0; i < 800; i++) {
      if (rollDrops(NODES.iron_rock, NEUTRAL_YIELD, without, NO_SKILLS).some((d) => d.item === 'coal')) {
        coalWithout++;
      }
    }
    expect(coalWithout).toBe(0);

    const with_ = new Rng(3);
    let coalWith = 0;
    for (let i = 0; i < 800; i++) {
      if (rollDrops(NODES.iron_rock, NEUTRAL_YIELD, with_, HAS_GEOLOGY).some((d) => d.item === 'coal')) {
        coalWith++;
      }
    }
    expect(coalWith).toBeGreaterThan(150);
  });

  it('multiplies quantities by gatherYield', () => {
    const base = new Rng(21);
    const boosted = new Rng(21);
    let plain = 0;
    let tripled = 0;
    for (let i = 0; i < 300; i++) {
      plain += rollDrops(NODES.tree, NEUTRAL_YIELD, base, NO_SKILLS).find((d) => d.item === 'wood')?.n ?? 0;
      tripled +=
        rollDrops(NODES.tree, withStats({ gatherYield: 3 }), boosted, NO_SKILLS).find((d) => d.item === 'wood')?.n ?? 0;
    }
    expect(plain).toBeGreaterThan(0);
    expect(tripled).toBeGreaterThanOrEqual(plain * 2.5);
  });

  it('applies a per-resource yield stat on top of gatherYield', () => {
    const a = new Rng(5);
    const b = new Rng(5);
    let plain = 0;
    let woody = 0;
    for (let i = 0; i < 300; i++) {
      plain += rollDrops(NODES.tree, NEUTRAL_YIELD, a, NO_SKILLS).find((d) => d.item === 'wood')?.n ?? 0;
      woody += rollDrops(NODES.tree, withStats({ woodYield: 2 }), b, NO_SKILLS).find((d) => d.item === 'wood')?.n ?? 0;
    }
    expect(woody).toBeGreaterThan(plain);
  });

  it('never rolls an archaeology find from an ordinary drop table', () => {
    const rng = new Rng(13);
    for (let i = 0; i < 3000; i++) {
      for (const drop of rollDrops(NODES.dig_spot, NEUTRAL_YIELD, rng, NO_SKILLS)) {
        expect(isArchaeologyItem(drop.item)).toBe(false);
      }
      for (const drop of rollDrops(NODES.fishing_spot, NEUTRAL_YIELD, rng, NO_SKILLS)) {
        expect(isArchaeologyItem(drop.item)).toBe(false);
      }
    }
  });

  it('is a pure function of (data, stats, rng stream)', () => {
    const a = rollDrops(NODES.obsidian_rock, NEUTRAL_YIELD, new Rng(88), NO_SKILLS);
    const b = rollDrops(NODES.obsidian_rock, NEUTRAL_YIELD, new Rng(88), NO_SKILLS);
    expect(a).toEqual(b);
  });
});

// ---------------------------------------------------------------------------
// Archaeology — the pity guarantee
// ---------------------------------------------------------------------------

describe('HarvestSystem / archaeology pity', () => {
  /**
   * Fishing spots and dig spots are hp-bounded; tests want an inexhaustible one.
   *
   * The starting kit has no rod or shovel — both are hand-crafted in the first
   * minute — so the kit is equipped here too.
   */
  function endlessSpot(h: SimHarness, node: 'fishing_spot' | 'dig_spot'): EntityId {
    const id = placeNode(h, node, { hp: 1_000_000 });
    h.store.txn('test:gatheringKit', () => {
      const p = player(h);
      p.gear.fishing_rod = 'fishing_rod_basic';
      p.gear.shovel = 'shovel_basic';
    });
    return id;
  }

  it('counts a failed cast as progress', () => {
    const h = sim(1);
    const spot = endlessSpot(h, 'fishing_spot');
    h.store.txn('test:energy', () => {
      player(h).energy = 10_000;
    });

    h.do({ t: 'Fish', spot });

    const attempts = player(h).archaeologyAttempts;
    // `anchor` is the only fish find available in the grass biome.
    expect((attempts['anchor'] ?? 0) + h.emitted('ArchaeologyFound').length).toBe(1);
  });

  it('hard-grants at pityAt, flagged viaPity', () => {
    const h = sim(2);
    const spot = endlessSpot(h, 'fishing_spot');
    const def = ARCHAEOLOGY.anchor;
    h.store.txn('test:atPity', () => {
      const p = player(h);
      p.energy = 10_000;
      p.archaeologyAttempts['anchor'] = def.pityAt;
    });

    h.do({ t: 'Fish', spot });

    const found = h.emitted('ArchaeologyFound');
    expect(found).toHaveLength(1);
    expect(found[0]?.item).toBe('anchor');
    expect(found[0]?.viaPity).toBe(true);
    expect(h.countItem('anchor')).toBe(1);
  });

  it('resets the counter on a find, so pity bounds a streak not a lifetime', () => {
    const h = sim(3);
    endlessSpot(h, 'dig_spot');
    const here = playerTile(h);
    h.store.txn('test:atPity', () => {
      const p = player(h);
      p.energy = 10_000;
      p.archaeologyAttempts['fossil'] = ARCHAEOLOGY.fossil.pityAt;
    });

    h.do({ t: 'Dig', tx: here.tx, ty: here.ty });

    expect(h.emitted('ArchaeologyFound').some((e) => e.item === 'fossil')).toBe(true);
    expect(player(h).archaeologyAttempts['fossil']).toBe(0);
  });

  it('grants a dig find with viaPity false when luck arrives early', () => {
    const h = sim(6);
    const spot = endlessSpot(h, 'dig_spot');
    expect(spot).toBeDefined();
    const here = playerTile(h);
    h.store.txn('test:energy', () => {
      player(h).energy = 100_000;
    });

    for (let i = 0; i < 200; i++) h.send({ t: 'Dig', tx: here.tx, ty: here.ty });
    h.tick(1);

    const lucky = h.emitted('ArchaeologyFound').filter((e) => !e.viaPity);
    expect(lucky.length).toBeGreaterThan(0);
  });

  it('increments digsPerformed and fishCaught per attempt', () => {
    const h = sim(7);
    const fishing = endlessSpot(h, 'fishing_spot');
    const here = playerTile(h);
    placeNode(h, 'dig_spot', { tx: here.tx, ty: here.ty, hp: 1_000_000 });
    h.store.txn('test:energy', () => {
      player(h).energy = 100_000;
    });

    h.send({ t: 'Fish', spot: fishing });
    h.send({ t: 'Fish', spot: fishing });
    h.send({ t: 'Dig', tx: here.tx, ty: here.ty });
    h.tick(1);

    expect(player(h).stats.fishCaught).toBe(2);
    expect(player(h).stats.digsPerformed).toBe(1);
  });

  it('rejects Fish against something that is not a fishing spot', () => {
    const h = sim();
    const node = placeNode(h, 'rock');
    h.do({ t: 'Fish', spot: node });
    expect(h.rejections().map((r) => r.reason)).toEqual(['wrongState']);
  });

  it('rejects Dig on a tile with no dig spot', () => {
    const h = sim();
    const here = playerTile(h);
    h.do({ t: 'Dig', tx: here.tx + 3, ty: here.ty });
    expect(h.rejections().map((r) => r.reason)).toEqual(['notFound']);
  });

  /**
   * 2000 simulated players, each casting until the guarantee is reached.
   *
   * Driven through the real system rather than a re-implementation of the curve,
   * which is the only version of this test that proves anything: the claim is
   * about what a player experiences, not about arithmetic in isolation.
   */
  it('gives every one of 2000 players the find within pityAt casts', () => {
    const h = sim(20_260_726);
    const spot = endlessSpot(h, 'fishing_spot');
    const def = ARCHAEOLOGY.anchor;
    const casts = def.pityAt + 1;
    let acquired = 0;

    for (let run = 0; run < 2000; run++) {
      h.store.txn('test:freshPlayer', (s) => {
        const p = player(h);
        p.energy = 1_000_000;
        p.archaeologyAttempts = {};
        p.inventory = p.inventory.map(() => null);
        s.world.drops = {};
      });
      h.clearEvents();

      for (let i = 0; i < casts; i++) h.send({ t: 'Fish', spot });
      h.tick(1);

      if (h.emitted('ArchaeologyFound').some((e) => e.item === 'anchor')) acquired++;
    }

    expect(acquired).toBe(2000);
  });

  it('finds the item well before the pity ceiling on average', () => {
    const h = sim(77);
    const spot = endlessSpot(h, 'fishing_spot');
    const def = ARCHAEOLOGY.anchor;
    const samples = 200;
    let total = 0;
    let worst = 0;

    for (let run = 0; run < samples; run++) {
      h.store.txn('test:freshPlayer', (s) => {
        const p = player(h);
        p.energy = 1_000_000;
        p.archaeologyAttempts = {};
        p.inventory = p.inventory.map(() => null);
        s.world.drops = {};
      });
      h.clearEvents();

      let casts = 0;
      while (casts < def.pityAt + 1) {
        h.do({ t: 'Fish', spot });
        casts++;
        if (h.emitted('ArchaeologyFound').some((e) => e.item === 'anchor')) break;
      }
      total += casts;
      worst = Math.max(worst, casts);
    }

    const mean = total / samples;
    // Pity is the floor under a bad streak, not the expected path. If the mean
    // crept toward the ceiling the mechanic would be a fixed grind in a costume.
    expect(mean).toBeLessThan(def.pityAt / 2);
    expect(worst).toBeLessThanOrEqual(def.pityAt + 1);
  });

  it('agrees with the published curve, including the pity ceiling', () => {
    const def = ARCHAEOLOGY.krakens_eye;
    expect(archaeologyChance(def, 0)).toBeCloseTo(def.baseChance, 10);
    expect(archaeologyChance(def, def.pityAt)).toBe(1);
    expect(archaeologyChance(def, def.pityAt - 1)).toBeLessThan(1);
  });
});

// ---------------------------------------------------------------------------
// Crops and pickup
// ---------------------------------------------------------------------------

describe('HarvestSystem / crops and pickup', () => {
  it('plants a seed, consuming exactly one', () => {
    const h = sim();
    const here = playerTile(h);
    h.giveItem('wheat_seed', 3);

    h.do({ t: 'PlantSeed', seed: 'wheat_seed', tx: here.tx, ty: here.ty });

    expect(h.countItem('wheat_seed')).toBe(2);
    expect(Object.keys(h.state.world.crops)).toHaveLength(1);
  });

  it('rejects planting without the seed, on an occupied tile, or with a non-seed', () => {
    const h = sim();
    const here = playerTile(h);

    h.do({ t: 'PlantSeed', seed: 'wheat_seed', tx: here.tx, ty: here.ty });
    expect(h.rejections().map((r) => r.reason)).toEqual(['insufficientItems']);

    h.clearEvents();
    h.giveItem('wheat_seed', 2);
    h.do({ t: 'PlantSeed', seed: 'wheat_seed', tx: here.tx, ty: here.ty });
    h.do({ t: 'PlantSeed', seed: 'wheat_seed', tx: here.tx, ty: here.ty });
    expect(h.rejections().map((r) => r.reason)).toEqual(['occupied']);

    h.clearEvents();
    h.giveItem('stone', 1);
    h.do({ t: 'PlantSeed', seed: 'stone', tx: here.tx + 1, ty: here.ty });
    expect(h.rejections().map((r) => r.reason)).toEqual(['malformed']);
  });

  it('refuses to harvest an immature crop and yields once it is grown', () => {
    const h = sim();
    const here = playerTile(h);
    h.giveItem('beet_seed', 1);
    h.do({ t: 'PlantSeed', seed: 'beet_seed', tx: here.tx, ty: here.ty });
    const cropId = Object.keys(h.state.world.crops)[0];
    if (cropId === undefined) throw new Error('crop not planted');
    const crop = asEntityId(cropId);

    h.do({ t: 'HarvestCrop', crop });
    expect(h.rejections().map((r) => r.reason)).toEqual(['wrongState']);

    h.clearEvents();
    h.store.txn('test:grow', (s) => {
      const c = s.world.crops[cropId];
      if (c !== undefined) c.growth = 1;
    });
    h.do({ t: 'HarvestCrop', crop });

    expect(h.countItem('beet')).toBeGreaterThanOrEqual(1);
    expect(h.emitted('CropHarvested')).toHaveLength(1);
    expect(h.state.world.crops[cropId]).toBeUndefined();
    expect(player(h).stats.cropsHarvested).toBe(1);
  });

  it('picks a ground drop up and removes the entity', () => {
    const h = sim();
    const p = player(h);
    const id = asEntityId('p1:drop-1');
    h.store.txn('test:drop', (s) => {
      s.world.drops[id] = { id, item: 'wood', n: 5, x: p.x, y: p.y, expiresAt: asTick(100_000) };
    });

    h.do({ t: 'PickUp', drop: id });

    expect(h.countItem('wood')).toBe(5);
    expect(h.state.world.drops[id]).toBeUndefined();
  });

  it('rejects a pickup out of range and one with nowhere to go', () => {
    const h = sim();
    const p = player(h);
    const far = asEntityId('p1:drop-far');
    const near = asEntityId('p1:drop-near');
    h.store.txn('test:drops', (s) => {
      s.world.drops[far] = { id: far, item: 'wood', n: 1, x: p.x + 500, y: p.y, expiresAt: asTick(100_000) };
      s.world.drops[near] = { id: near, item: 'wood', n: 1, x: p.x, y: p.y, expiresAt: asTick(100_000) };
    });

    h.do({ t: 'PickUp', drop: far });
    expect(h.rejections().map((r) => r.reason)).toEqual(['outOfRange']);

    h.clearEvents();
    h.store.txn('test:fill', () => {
      player(h).inventory = player(h).inventory.map(() => ({ item: 'gold_ore' as ItemId, n: 1 }));
    });
    h.do({ t: 'PickUp', drop: near });
    expect(h.rejections().map((r) => r.reason)).toEqual(['inventoryFull']);
    expect(h.state.world.drops[near]?.n).toBe(1);
  });

  it('expires ground drops so an unvisited parcel cannot accumulate forever', () => {
    const h = sim();
    const id = asEntityId('p1:drop-old');
    h.store.txn('test:oldDrop', (s) => {
      s.world.drops[id] = { id, item: 'wood', n: 1, x: 0, y: 0, expiresAt: s.world.tick };
    });

    h.tick(1);

    expect(h.state.world.drops[id]).toBeUndefined();
    expect(BALANCE.world.dropLifetimeTicks).toBeGreaterThan(0);
  });

  it('leaves nothing dangling and no NaN in state', () => {
    const h = sim();
    breakNode(h, placeNode(h, 'rock'));
    h.tick(3);
    h.assertSettled();
    h.assertNoNaN();
  });
});
