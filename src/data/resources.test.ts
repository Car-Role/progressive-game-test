/**
 * Data-integrity tests for the resource and node tables.
 *
 * These assert *shapes and curves*, never exact numbers. A balance pass must be
 * able to retune every value in `resources.ts` without editing this file — if a
 * test here breaks on a rebalance, the test is wrong, not the balance.
 */

import { describe, expect, it } from 'vitest';
import { SPRITE_FRAMES } from '../generated/assets.gen';
import { BIOME_IDS, NODE_IDS } from './ids/world';
import { ARCHAEOLOGY_ITEM_IDS, RESOURCE_IDS } from './ids/resources';
import { ITEM_IDS } from './ids';
import type { ItemId } from './ids';
import type { BiomeId, NodeId } from './ids/world';
import type { ResourceId } from './ids/resources';
import type { Tier } from './schema/items';
import { CRAFTED_RESOURCE_IDS, RAW_RESOURCE_IDS, RESOURCES } from './resources';
import { NODES, biomeSpawnWeight, nodesInBiome } from './nodes';

const SPRITE_NAMES = new Set(Object.keys(SPRITE_FRAMES));
const ITEM_SET = new Set<string>(ITEM_IDS);
const BIOME_SET = new Set<string>(BIOME_IDS);

/**
 * Raw resources that no node produces because an enemy or a chest does.
 * Kept here rather than imported from `enemies.ts` so this suite stays
 * independent of a table another agent owns; the enemy table's own tests are
 * responsible for proving these actually drop.
 */
const ENEMY_SOURCED: readonly ResourceId[] = ['jelly', 'demon_horn'];

/**
 * Value bands per tier. Deliberately wide and overlapping: the invariant worth
 * protecting is "a tier-4 material is never priced like a tier-1 one", not any
 * particular number.
 */
const VALUE_BANDS: Record<Tier, readonly [number, number]> = {
  0: [1, 10],
  1: [4, 40],
  2: [15, 120],
  3: [50, 400],
  4: [150, 1200],
  5: [500, 8000],
};

const TIERS: readonly Tier[] = [0, 1, 2, 3, 4, 5];

function nodeIds(): readonly NodeId[] {
  return NODE_IDS;
}

describe('RESOURCES — completeness', () => {
  it('has an entry for every ResourceId', () => {
    const missing = RESOURCE_IDS.filter((id) => RESOURCES[id] === undefined);
    expect(missing).toEqual([]);
  });

  it('has no entries beyond the frozen vocabulary', () => {
    const known = new Set<string>(RESOURCE_IDS);
    expect(Object.keys(RESOURCES).filter((k) => !known.has(k))).toEqual([]);
  });

  it('has no duplicate ids in RESOURCE_IDS', () => {
    expect(new Set(RESOURCE_IDS).size).toBe(RESOURCE_IDS.length);
  });

  it('sets each def.id equal to its key', () => {
    for (const id of RESOURCE_IDS) expect(RESOURCES[id].id).toBe(id);
  });

  it('partitions cleanly into raw and crafted', () => {
    expect(RAW_RESOURCE_IDS.length + CRAFTED_RESOURCE_IDS.length).toBe(RESOURCE_IDS.length);
    const overlap = RAW_RESOURCE_IDS.filter((id) => CRAFTED_RESOURCE_IDS.includes(id));
    expect(overlap).toEqual([]);
  });
});

describe('RESOURCES — art', () => {
  it('gives every resource a sprite that exists in SPRITE_FRAMES', () => {
    const bad = RESOURCE_IDS.filter((id) => !SPRITE_NAMES.has(RESOURCES[id].sprite));
    expect(bad).toEqual([]);
  });

  it('does not reuse one sprite for two resources', () => {
    const seen = new Map<string, ResourceId>();
    const dupes: string[] = [];
    for (const id of RESOURCE_IDS) {
      const sprite = RESOURCES[id].sprite;
      const prev = seen.get(sprite);
      if (prev !== undefined) dupes.push(`${sprite}: ${prev} & ${id}`);
      seen.set(sprite, id);
    }
    expect(dupes).toEqual([]);
  });
});

describe('RESOURCES — numbers', () => {
  it('keeps every tier within 0..5', () => {
    for (const id of RESOURCE_IDS) {
      expect(RESOURCES[id].tier).toBeGreaterThanOrEqual(0);
      expect(RESOURCES[id].tier).toBeLessThanOrEqual(5);
    }
  });

  it('gives every resource a positive value', () => {
    const bad = RESOURCE_IDS.filter((id) => !(RESOURCES[id].value > 0));
    expect(bad).toEqual([]);
  });

  it('gives every resource a positive integer stack size', () => {
    for (const id of RESOURCE_IDS) {
      const stack = RESOURCES[id].stack;
      expect(stack).toBeGreaterThan(0);
      expect(Number.isInteger(stack)).toBe(true);
    }
  });

  it('uses value bands that are themselves non-decreasing', () => {
    for (let i = 1; i < TIERS.length; i++) {
      const prev = VALUE_BANDS[TIERS[i - 1] ?? 0];
      const cur = VALUE_BANDS[TIERS[i] ?? 0];
      expect(cur[0]).toBeGreaterThanOrEqual(prev[0]);
      expect(cur[1]).toBeGreaterThanOrEqual(prev[1]);
    }
  });

  it('prices every resource inside its tier band', () => {
    const offenders: string[] = [];
    for (const id of RESOURCE_IDS) {
      const def = RESOURCES[id];
      const band = VALUE_BANDS[def.tier];
      if (def.value < band[0] || def.value > band[1]) {
        offenders.push(`${id} (tier ${def.tier}) = ${def.value}, band ${band[0]}..${band[1]}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('never lets a tier-5 material be cheaper than the most expensive tier-1 one', () => {
    const maxT1 = Math.max(...RESOURCE_IDS.filter((id) => RESOURCES[id].tier === 1).map((id) => RESOURCES[id].value));
    const minT5 = Math.min(...RESOURCE_IDS.filter((id) => RESOURCES[id].tier === 5).map((id) => RESOURCES[id].value));
    expect(minT5).toBeGreaterThan(maxT1);
  });

  it('stacks high-tier material no higher than low-tier material', () => {
    const maxStackOf = (tier: Tier): number =>
      Math.max(0, ...RESOURCE_IDS.filter((id) => RESOURCES[id].tier === tier).map((id) => RESOURCES[id].stack));
    expect(maxStackOf(5)).toBeLessThanOrEqual(maxStackOf(0));
  });
});

describe('RESOURCES — biomes', () => {
  it('only names real biomes', () => {
    const bad: string[] = [];
    for (const id of RESOURCE_IDS) {
      for (const b of RESOURCES[id].biomes) if (!BIOME_SET.has(b)) bad.push(`${id}: ${b}`);
    }
    expect(bad).toEqual([]);
  });

  it('leaves crafted materials biome-agnostic (they are made, not found)', () => {
    const bad = CRAFTED_RESOURCE_IDS.filter((id) => RESOURCES[id].biomes.length > 0);
    expect(bad).toEqual([]);
  });
});

describe('NODES — completeness', () => {
  it('has an entry for every NodeId', () => {
    const missing = nodeIds().filter((id) => NODES[id] === undefined);
    expect(missing).toEqual([]);
  });

  it('has no duplicate ids in NODE_IDS', () => {
    expect(new Set(NODE_IDS).size).toBe(NODE_IDS.length);
  });

  it('sets each def.id equal to its key', () => {
    for (const id of nodeIds()) expect(NODES[id].id).toBe(id);
  });

  it('gives every node a sprite that exists in SPRITE_FRAMES', () => {
    const bad = nodeIds().filter((id) => !SPRITE_NAMES.has(NODES[id].sprite));
    expect(bad).toEqual([]);
  });

  it('keeps every node tier within 0..5', () => {
    for (const id of nodeIds()) {
      expect(NODES[id].tier).toBeGreaterThanOrEqual(0);
      expect(NODES[id].tier).toBeLessThanOrEqual(5);
    }
  });

  it('gives every node sane hp, energy, respawn, weight, xp and size', () => {
    for (const id of nodeIds()) {
      const n = NODES[id];
      expect(n.hp, id).toBeGreaterThan(0);
      expect(n.energy, id).toBeGreaterThan(0);
      expect(n.respawnTicks, id).toBeGreaterThan(0);
      expect(n.weight, id).toBeGreaterThan(0);
      expect(n.xp, id).toBeGreaterThanOrEqual(0);
      expect(n.size[0], id).toBeGreaterThan(0);
      expect(n.size[1], id).toBeGreaterThan(0);
    }
  });

  it('names a valid harvesting tool for every node', () => {
    const valid = new Set(['pickaxe', 'axe', 'shovel', 'fishing_rod', 'hands']);
    const bad = nodeIds().filter((id) => !valid.has(NODES[id].tool));
    expect(bad).toEqual([]);
  });
});

describe('NODES — drops', () => {
  it('only drops real ItemIds', () => {
    const bad: string[] = [];
    for (const id of nodeIds()) {
      for (const d of NODES[id].drops) if (!ITEM_SET.has(d.item)) bad.push(`${id}: ${d.item}`);
    }
    expect(bad).toEqual([]);
  });

  it('keeps every drop chance within 0..1', () => {
    const bad: string[] = [];
    for (const id of nodeIds()) {
      for (const d of NODES[id].drops) {
        if (!(d.chance > 0 && d.chance <= 1)) bad.push(`${id}/${d.item}: ${d.chance}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('keeps min <= max and min >= 1 on every drop', () => {
    const bad: string[] = [];
    for (const id of nodeIds()) {
      for (const d of NODES[id].drops) {
        if (d.min < 1 || d.min > d.max) bad.push(`${id}/${d.item}: ${d.min}..${d.max}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('keeps every oneOf group summing to at most 1 (a rock yields at most one gem)', () => {
    const bad: string[] = [];
    for (const id of nodeIds()) {
      const groups = new Map<string, number>();
      for (const d of NODES[id].drops) {
        if (d.oneOf === undefined) continue;
        groups.set(d.oneOf, (groups.get(d.oneOf) ?? 0) + d.chance);
      }
      for (const [g, sum] of groups) if (sum > 1) bad.push(`${id}/${g} = ${sum}`);
    }
    expect(bad).toEqual([]);
  });

  it('gives every pickaxe rock a mutually-exclusive gem group', () => {
    const rocks = nodeIds().filter((id) => NODES[id].tool === 'pickaxe' && id !== 'uranium_vein');
    for (const id of rocks) {
      const gemDrops = NODES[id].drops.filter((d) => d.oneOf !== undefined);
      expect(gemDrops.length, id).toBeGreaterThan(0);
      const groups = new Set(gemDrops.map((d) => d.oneOf));
      expect(groups.size, id).toBe(1);
    }
  });

  it('gates coal from ore rock behind the Geology skill', () => {
    const oreRocks: readonly NodeId[] = ['rock', 'iron_rock', 'gold_rock', 'crystal_rock', 'mithril_rock'];
    for (const id of oreRocks) {
      const coal = NODES[id].drops.find((d) => d.item === 'coal');
      expect(coal, id).toBeDefined();
      expect(coal?.when).toEqual([{ c: 'hasSkill', skill: 'geology' }]);
    }
  });

  it('never drops a crafted material from a node', () => {
    const crafted = new Set<string>(CRAFTED_RESOURCE_IDS);
    const bad: string[] = [];
    for (const id of nodeIds()) {
      for (const d of NODES[id].drops) if (crafted.has(d.item)) bad.push(`${id}: ${d.item}`);
    }
    expect(bad).toEqual([]);
  });

  it('sources archaeology items from dig spots and fishing spots only', () => {
    const arch = new Set<string>(ARCHAEOLOGY_ITEM_IDS);
    const providers = new Set<NodeId>();
    for (const id of nodeIds()) {
      if (NODES[id].drops.some((d) => arch.has(d.item))) providers.add(id);
    }
    expect([...providers].sort()).toEqual(['dig_spot', 'fishing_spot']);
    const covered = new Set<ItemId>();
    for (const id of providers) {
      for (const d of NODES[id].drops) if (arch.has(d.item)) covered.add(d.item);
    }
    expect(covered.size).toBe(ARCHAEOLOGY_ITEM_IDS.length);
  });
});

describe('NODES — biomes and tool gating', () => {
  it('only names real biomes', () => {
    const bad: string[] = [];
    for (const id of nodeIds()) {
      for (const b of NODES[id].biomes) if (!BIOME_SET.has(b)) bad.push(`${id}: ${b}`);
    }
    expect(bad).toEqual([]);
  });

  it('gives every biome at least one node and a positive spawn weight', () => {
    for (const b of BIOME_IDS) {
      expect(nodesInBiome(b).length, b).toBeGreaterThan(0);
      expect(biomeSpawnWeight(b), b).toBeGreaterThan(0);
    }
  });

  it('keeps the starting biome harvestable with starting tools (no node above tier 1)', () => {
    const tooHard = nodesInBiome('grass').filter((n) => n.tier > 1);
    expect(tooHard.map((n) => n.id)).toEqual([]);
  });

  it('places tier 5 nodes in the void only', () => {
    const bad = nodeIds()
      .filter((id) => NODES[id].tier === 5)
      .filter((id) => NODES[id].biomes.some((b: BiomeId) => b !== 'void'));
    expect(bad).toEqual([]);
  });
});

describe('sourcing', () => {
  it('sources every raw resource from a node, an enemy or a starting item', () => {
    const fromNodes = new Set<string>();
    for (const id of nodeIds()) for (const d of NODES[id].drops) fromNodes.add(d.item);
    const orphans = RAW_RESOURCE_IDS.filter(
      (id) => !fromNodes.has(id) && !ENEMY_SOURCED.includes(id),
    );
    expect(orphans, `raw resources with no source: ${orphans.join(', ')}`).toEqual([]);
  });

  it('does not list an enemy-sourced resource that a node already drops', () => {
    const fromNodes = new Set<string>();
    for (const id of nodeIds()) for (const d of NODES[id].drops) fromNodes.add(d.item);
    const redundant = ENEMY_SOURCED.filter((id) => fromNodes.has(id));
    expect(redundant).toEqual([]);
  });
});
