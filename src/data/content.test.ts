/**
 * Data-integrity tests for enemies, biomes, quests, NPCs, dialogue, the museum,
 * dungeons and shrines.
 *
 * The two that carry real weight:
 *
 *   - ARCHAEOLOGY PITY is Monte-Carlo'd, 5000 simulated players per item. The
 *     original's sub-0.01% archaeology rates were the most cited indefensible
 *     number in it; a pity floor that is merely *declared* would be the same
 *     promise with better marketing, so it is measured.
 *   - THE DIALOGUE GRAPH is walked exhaustively. A `goto` naming a node that
 *     does not exist strands the player in a conversation with no exit, and
 *     that is a class of bug no amount of manual QA reliably catches.
 */

import { describe, expect, it } from 'vitest';
import { SPRITE_FRAMES, TILESETS } from '../generated/assets.gen';
import { ITEM_IDS } from './ids';
import { STAT_COUNTER_IDS } from './ids/content';
import {
  BIOME_IDS, BOSS_IDS, DUNGEON_IDS, ENEMY_IDS, NODE_IDS, REGULAR_ENEMY_IDS, WEATHER_IDS,
} from './ids/world';
import { BUNDLE_IDS, NPC_IDS, PUZZLE_IDS, QUEST_IDS } from './ids/content';
import { ARCHAEOLOGY_ITEM_IDS } from './ids/resources';
import type { Objective } from './schema/content';
import type { Reward } from './schema/effects';
import { BIOMES, GRID_BIOME_IDS, WEATHER } from './biomes';
import { BOSSES, ENEMIES } from './enemies';
import { DIALOGUE, NPCS, QUESTS } from './quests';
import { ARCHAEOLOGY, BUNDLES, archaeologyChance } from './museum';
import { DUNGEONS, SHRINES, shrineCooldownTicks } from './dungeons';
import { PUZZLES } from './puzzles';
import { STRUCTURES } from './structures';

const ITEMS = new Set<string>(ITEM_IDS);
const NODES = new Set<string>(NODE_IDS);
const isSprite = (name: string): boolean => Object.hasOwn(SPRITE_FRAMES, name);

/** Deterministic PRNG. A flaky Monte-Carlo test is worse than none. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function expectValidRewards(rewards: readonly Reward[], label: string): void {
  expect(rewards.length, label).toBeGreaterThan(0);
  for (const r of rewards) {
    switch (r.r) {
      case 'item':
        expect(ITEMS.has(r.item), `${label}: ${r.item}`).toBe(true);
        expect(r.n, label).toBeGreaterThan(0);
        break;
      case 'coins':
      case 'xp':
      case 'skillPoint':
      case 'maxHealth':
        expect(r.n, label).toBeGreaterThan(0);
        break;
      case 'unlockLand':
        expect(r.land, label).toBeGreaterThanOrEqual(0);
        break;
      case 'unlockRecipe':
        expect(r.recipe.length, label).toBeGreaterThan(0);
        break;
      case 'buff':
        expect(r.ticks, label).toBeGreaterThan(0);
        expect(r.mods.length, label).toBeGreaterThan(0);
        break;
      case 'lootTable':
        expect(r.table.length, label).toBeGreaterThan(0);
        expect(r.rolls, label).toBeGreaterThan(0);
        break;
      case 'feat':
        expect(r.feat.length, label).toBeGreaterThan(0);
        break;
    }
  }
}

// ===========================================================================
// Enemies
// ===========================================================================

describe('enemies: completeness', () => {
  it('defines all 22 enemies', () => {
    expect(Object.keys(ENEMIES).sort()).toEqual([...ENEMY_IDS].sort());
    expect(ENEMY_IDS).toHaveLength(22);
  });

  it('keys every entry by its own id and points at a real sprite', () => {
    for (const id of ENEMY_IDS) {
      expect(ENEMIES[id].id).toBe(id);
      expect(isSprite(ENEMIES[id].sprite), `${id} -> ${ENEMIES[id].sprite}`).toBe(true);
    }
  });

  it('marks exactly the six bosses as bosses', () => {
    const flagged = ENEMY_IDS.filter((id) => ENEMIES[id].isBoss === true);
    expect(flagged.sort()).toEqual([...BOSS_IDS].sort());
  });
});

describe('enemies: the difficulty curve is real', () => {
  const byTier = (ids: readonly (typeof ENEMY_IDS)[number][]): Map<number, number[][]> => {
    const m = new Map<number, number[][]>();
    for (const id of ids) {
      const e = ENEMIES[id];
      const bucket = m.get(e.tier) ?? [];
      bucket.push([e.hp, e.damage]);
      m.set(e.tier, bucket);
    }
    return m;
  };

  it('never lets a regular enemy of tier N have less HP than one of tier N+1', () => {
    const m = byTier(REGULAR_ENEMY_IDS);
    const tiers = [...m.keys()].sort((a, b) => a - b);
    for (let i = 1; i < tiers.length; i++) {
      const prev = Math.max(...(m.get(tiers[i - 1] ?? 0) ?? []).map((x) => x[0] ?? 0));
      const next = Math.min(...(m.get(tiers[i] ?? 0) ?? []).map((x) => x[0] ?? 0));
      expect(next, `tier ${tiers[i]} hp`).toBeGreaterThan(prev);
    }
  });

  it('does the same for damage', () => {
    const m = byTier(REGULAR_ENEMY_IDS);
    const tiers = [...m.keys()].sort((a, b) => a - b);
    for (let i = 1; i < tiers.length; i++) {
      const prev = Math.max(...(m.get(tiers[i - 1] ?? 0) ?? []).map((x) => x[1] ?? 0));
      const next = Math.min(...(m.get(tiers[i] ?? 0) ?? []).map((x) => x[1] ?? 0));
      expect(next, `tier ${tiers[i]} damage`).toBeGreaterThan(prev);
    }
  });

  it('scales bosses upward by tier too', () => {
    const m = byTier(BOSS_IDS);
    const tiers = [...m.keys()].sort((a, b) => a - b);
    for (let i = 1; i < tiers.length; i++) {
      const prev = Math.max(...(m.get(tiers[i - 1] ?? 0) ?? []).map((x) => x[0] ?? 0));
      const next = Math.min(...(m.get(tiers[i] ?? 0) ?? []).map((x) => x[0] ?? 0));
      expect(next, `boss tier ${tiers[i]}`).toBeGreaterThan(prev);
    }
  });

  it('makes every boss tougher than every regular enemy of its tier', () => {
    for (const boss of BOSS_IDS) {
      const tier = ENEMIES[boss].tier;
      for (const id of REGULAR_ENEMY_IDS) {
        if (ENEMIES[id].tier !== tier) continue;
        expect(ENEMIES[boss].hp, `${boss} vs ${id}`).toBeGreaterThan(ENEMIES[id].hp);
      }
    }
  });
});

describe('enemies: AI profiles', () => {
  it('gives every ranged enemy a projectile', () => {
    for (const id of ENEMY_IDS) {
      const ai = ENEMIES[id].ai;
      if (ai.kind !== 'ranged') continue;
      expect(ai.projectile, `${id} is ranged with no projectile`).toBeDefined();
    }
  });

  it('points every projectile at a real sprite moving at a positive speed', () => {
    for (const id of ENEMY_IDS) {
      const p = ENEMIES[id].ai.projectile;
      if (p === undefined) continue;
      expect(isSprite(p.sprite), `${id} -> ${p.sprite}`).toBe(true);
      expect(p.speed, id).toBeGreaterThan(0);
    }
  });

  it('keeps aggro range at or beyond attack range', () => {
    for (const id of ENEMY_IDS) {
      const ai = ENEMIES[id].ai;
      expect(ai.aggroRange, id).toBeGreaterThanOrEqual(ai.attackRange);
      expect(ai.attackPeriodTicks, id).toBeGreaterThan(0);
      expect(ai.fleeBelow, id).toBeGreaterThanOrEqual(0);
      expect(ai.fleeBelow, id).toBeLessThan(1);
    }
  });

  it('keeps stationary enemies stationary', () => {
    for (const id of ENEMY_IDS) {
      if (ENEMIES[id].ai.kind !== 'stationary') continue;
      expect(ENEMIES[id].ai.speed, id).toBe(0);
      expect(ENEMIES[id].ai.leashRange, id).toBe(0);
    }
  });

  it('makes the graveyard set nocturnal', () => {
    for (const id of ['undead_boar', 'skeleton', 'skeleton_archer', 'ghost'] as const) {
      expect(ENEMIES[id].nocturnal, id).toBe(true);
    }
  });
});

describe('enemies: drops and spawning', () => {
  it('references only real ItemIds with sane ranges', () => {
    for (const id of ENEMY_IDS) {
      for (const d of ENEMIES[id].drops) {
        expect(ITEMS.has(d.item), `${id}: ${d.item}`).toBe(true);
        expect(d.min, id).toBeGreaterThan(0);
        expect(d.max, id).toBeGreaterThanOrEqual(d.min);
        expect(d.chance, id).toBeGreaterThan(0);
        expect(d.chance, id).toBeLessThanOrEqual(1);
      }
    }
  });

  it('gives every enemy a coin range, xp, a footprint and at least one biome', () => {
    for (const id of ENEMY_IDS) {
      const e = ENEMIES[id];
      const [lo, hi] = e.coinDrop;
      expect(lo, id).toBeGreaterThanOrEqual(0);
      expect(hi, id).toBeGreaterThanOrEqual(lo);
      expect(e.xp, id).toBeGreaterThan(0);
      expect(e.size[0], id).toBeGreaterThan(0);
      expect(e.size[1], id).toBeGreaterThan(0);
      expect(e.biomes.length, id).toBeGreaterThan(0);
      for (const b of e.biomes) expect(BIOME_IDS, id).toContain(b);
    }
  });

  it('gives every regular enemy a positive spawn weight and every boss none', () => {
    for (const id of REGULAR_ENEMY_IDS) expect(ENEMIES[id].weight, id).toBeGreaterThan(0);
    for (const id of BOSS_IDS) expect(ENEMIES[id].weight, id).toBe(0);
  });
});

describe('bosses: phases', () => {
  it('gives every boss at least two phases', () => {
    for (const id of BOSS_IDS) expect(BOSSES[id].phases.length, id).toBeGreaterThanOrEqual(2);
  });

  it('declines every phase threshold strictly, starting at full health', () => {
    for (const id of BOSS_IDS) {
      const fracs = BOSSES[id].phases.map((p) => p.atHealthFrac);
      expect(fracs[0], id).toBe(1);
      for (let i = 1; i < fracs.length; i++) {
        expect(fracs[i] ?? 1, `${id} phase ${i}`).toBeLessThan(fracs[i - 1] ?? 1);
        expect(fracs[i] ?? 0, `${id} phase ${i}`).toBeGreaterThan(0);
      }
    }
  });

  it('telegraphs every phase change', () => {
    for (const id of BOSS_IDS) {
      for (const p of BOSSES[id].phases) expect(p.telegraphMs, id).toBeGreaterThan(0);
    }
  });

  it('summons only real enemies, in positive numbers', () => {
    for (const id of BOSS_IDS) {
      for (const p of BOSSES[id].phases) {
        for (const s of p.summons ?? []) {
          expect(ENEMY_IDS, `${id} summons ${s.enemy}`).toContain(s.enemy);
          expect(s.n, id).toBeGreaterThan(0);
        }
      }
    }
  });

  it('guarantees real items and names a music key', () => {
    for (const id of BOSS_IDS) {
      expect(BOSSES[id].guaranteed.length, id).toBeGreaterThan(0);
      for (const g of BOSSES[id].guaranteed) {
        expect(ITEMS.has(g.item), `${id}: ${g.item}`).toBe(true);
        expect(g.n, id).toBeGreaterThan(0);
      }
      expect(BOSSES[id].musicKey.length, id).toBeGreaterThan(0);
    }
  });
});

// ===========================================================================
// Biomes and weather
// ===========================================================================

describe('biomes', () => {
  it('defines all 6', () => {
    expect(Object.keys(BIOMES).sort()).toEqual([...BIOME_IDS].sort());
  });

  it('names a tileset that the asset pipeline actually baked', () => {
    for (const id of BIOME_IDS) {
      expect(Object.hasOwn(TILESETS, BIOMES[id].tileset), `${id} -> ${BIOMES[id].tileset}`).toBe(true);
    }
  });

  it('populates every biome with real nodes and real enemies', () => {
    for (const id of BIOME_IDS) {
      expect(BIOMES[id].nodes.length, id).toBeGreaterThan(0);
      expect(BIOMES[id].enemies.length, id).toBeGreaterThan(0);
      for (const n of BIOMES[id].nodes) expect(NODES.has(n), `${id}: ${n}`).toBe(true);
      for (const e of BIOMES[id].enemies) expect(ENEMY_IDS, `${id}: ${e}`).toContain(e);
    }
  });

  it('raises land cost and gem chance monotonically along the biome order', () => {
    for (let i = 1; i < BIOME_IDS.length; i++) {
      const prev = BIOMES[BIOME_IDS[i - 1] ?? 'grass'];
      const next = BIOMES[BIOME_IDS[i] ?? 'grass'];
      expect(next.landCostBase, next.id).toBeGreaterThan(prev.landCostBase);
      expect(next.gemChanceMul, next.id).toBeGreaterThan(prev.gemChanceMul);
      expect(next.landCostGrowth, next.id).toBeGreaterThanOrEqual(prev.landCostGrowth);
    }
  });

  it('makes only the void portal-only, and keeps it off the shrine grid', () => {
    for (const id of BIOME_IDS) {
      expect(BIOMES[id].portalOnly === true, id).toBe(id === 'void');
    }
    expect(GRID_BIOME_IDS).toHaveLength(5);
    expect(GRID_BIOME_IDS).not.toContain('void');
  });

  it('names a day and a night music key for every biome', () => {
    // AUDIO is empty until the audio pass runs; these are plain keys by design.
    for (const id of BIOME_IDS) {
      expect(BIOMES[id].musicDay.length, id).toBeGreaterThan(0);
      expect(BIOMES[id].musicNight.length, id).toBeGreaterThan(0);
      expect(BIOMES[id].musicDay, id).not.toBe(BIOMES[id].musicNight);
    }
  });

  it('draws every biome weather state from the weather table', () => {
    for (const id of BIOME_IDS) {
      expect(BIOMES[id].weather.length, id).toBeGreaterThan(0);
      for (const w of BIOMES[id].weather) {
        expect(WEATHER_IDS, `${id}: ${w}`).toContain(w);
        expect(WEATHER[w].biomes, `${w} does not list ${id}`).toContain(id);
      }
    }
  });
});

describe('weather', () => {
  it('defines all 6 states with real particles and positive durations', () => {
    expect(Object.keys(WEATHER).sort()).toEqual([...WEATHER_IDS].sort());
    for (const id of WEATHER_IDS) {
      const w = WEATHER[id];
      if (w.particle !== null) expect(isSprite(w.particle), `${id} -> ${w.particle}`).toBe(true);
      const [lo, hi] = w.durationTicks;
      expect(lo, id).toBeGreaterThan(0);
      expect(hi, id).toBeGreaterThanOrEqual(lo);
      expect(w.weight, id).toBeGreaterThan(0);
    }
  });
});

// ===========================================================================
// Quests, NPCs, dialogue
// ===========================================================================

describe('quests', () => {
  const checkObjective = (o: Objective, label: string): void => {
    switch (o.o) {
      case 'collect':
        expect(ITEMS.has(o.item), `${label}: ${o.item}`).toBe(true);
        expect(o.n, label).toBeGreaterThan(0);
        break;
      case 'kill':
        expect(ENEMY_IDS, label).toContain(o.enemy);
        expect(o.n, label).toBeGreaterThan(0);
        break;
      case 'build':
        expect(Object.hasOwn(STRUCTURES, o.structure), label).toBe(true);
        expect(o.n, label).toBeGreaterThan(0);
        break;
      case 'reach':
        expect(o.land, label).toBeGreaterThanOrEqual(0);
        break;
      case 'solve':
        expect(PUZZLE_IDS, label).toContain(o.puzzle);
        break;
      case 'clear':
        expect(DUNGEON_IDS, label).toContain(o.dungeon);
        break;
      case 'craft':
        expect(o.recipe.length, label).toBeGreaterThan(0);
        expect(o.n, label).toBeGreaterThan(0);
        break;
      case 'talk':
        expect(NPC_IDS, label).toContain(o.npc);
        break;
      case 'stat':
        expect(STAT_COUNTER_IDS, label).toContain(o.key);
        expect(o.n, label).toBeGreaterThan(0);
        break;
    }
  };

  it('defines all 10 quests', () => {
    expect(Object.keys(QUESTS).sort()).toEqual([...QUEST_IDS].sort());
  });

  it('gives every quest at least one valid objective', () => {
    for (const id of QUEST_IDS) {
      expect(QUESTS[id].objectives.length, id).toBeGreaterThan(0);
      for (const o of QUESTS[id].objectives) checkObjective(o, `${id}/${o.o}`);
    }
  });

  it('gives every quest valid rewards', () => {
    for (const id of QUEST_IDS) expectValidRewards(QUESTS[id].rewards, id);
  });

  it('assigns every quest to a real NPC that offers it back', () => {
    for (const id of QUEST_IDS) {
      const npc = QUESTS[id].npc;
      expect(NPC_IDS, id).toContain(npc);
      expect(NPCS[npc].quests, `${npc} does not offer ${id}`).toContain(id);
    }
  });
});

describe('npcs', () => {
  it('defines all 11 with real sprites and real biomes', () => {
    expect(Object.keys(NPCS).sort()).toEqual([...NPC_IDS].sort());
    for (const id of NPC_IDS) {
      expect(isSprite(NPCS[id].sprite), `${id} -> ${NPCS[id].sprite}`).toBe(true);
      expect(BIOME_IDS, id).toContain(NPCS[id].biome);
    }
  });

  it('only lists quests that exist', () => {
    for (const id of NPC_IDS) {
      for (const q of NPCS[id].quests) {
        expect(QUEST_IDS, `${id}: ${q}`).toContain(q);
        expect(QUESTS[q].npc, `${q} belongs to ${QUESTS[q].npc}, not ${id}`).toBe(id);
      }
    }
  });

  it('sells only real items at positive prices', () => {
    for (const id of NPC_IDS) {
      for (const entry of NPCS[id].shop ?? []) {
        expect(ITEMS.has(entry.item), `${id}: ${entry.item}`).toBe(true);
        expect(entry.price, id).toBeGreaterThan(0);
        expect(entry.stock, id).toBeGreaterThan(0);
      }
    }
  });

  it('makes the secret merchant a night-time chance encounter', () => {
    const m = NPCS.secret_merchant;
    expect(m.activeWindow).toBeDefined();
    const [from, to] = m.activeWindow ?? [0, 0];
    expect(from).toBeGreaterThan(0);
    expect(to).toBeGreaterThan(from);
    expect(to).toBeLessThanOrEqual(1);
    expect(m.appearChance ?? 0).toBeGreaterThan(0);
    expect(m.appearChance ?? 1).toBeLessThan(1);
    expect((m.shop ?? []).length).toBeGreaterThan(0);
  });

  it('gives no other NPC an appearance window — they must be findable', () => {
    for (const id of NPC_IDS) {
      if (id === 'secret_merchant') continue;
      expect(NPCS[id].activeWindow, id).toBeUndefined();
      expect(NPCS[id].appearChance, id).toBeUndefined();
    }
  });
});

describe('dialogue', () => {
  it('resolves every goto and next to a real node or to null', () => {
    for (const [id, node] of Object.entries(DIALOGUE)) {
      expect(node.id, `${id} is keyed wrong`).toBe(id);
      if (node.next !== undefined) {
        expect(Object.hasOwn(DIALOGUE, node.next), `${id} -> ${node.next}`).toBe(true);
      }
      for (const choice of node.choices ?? []) {
        if (choice.goto === null) continue;
        expect(Object.hasOwn(DIALOGUE, choice.goto), `${id} -> ${choice.goto}`).toBe(true);
      }
    }
  });

  it('leaves no dead ends: every node either continues or offers a way out', () => {
    for (const [id, node] of Object.entries(DIALOGUE)) {
      const hasExit = node.next !== undefined || (node.choices ?? []).length > 0;
      expect(hasExit, `${id} is a dead end`).toBe(true);
    }
  });

  it('lets every conversation reach a close', () => {
    // Every node must have a path to `goto: null`, so no branch can trap the
    // player in a cycle with no exit.
    const closes = new Set<string>();
    let changed = true;
    while (changed) {
      changed = false;
      for (const [id, node] of Object.entries(DIALOGUE)) {
        if (closes.has(id)) continue;
        const canClose = (node.choices ?? []).some((c) => c.goto === null || closes.has(c.goto ?? ''));
        if (canClose) {
          closes.add(id);
          changed = true;
        }
      }
    }
    for (const id of Object.keys(DIALOGUE)) expect(closes.has(id), `${id} cannot be closed`).toBe(true);
  });

  it('resolves every quest dialogue reference', () => {
    for (const id of QUEST_IDS) {
      const q = QUESTS[id];
      for (const node of [q.dialogueStart, q.dialogueActive, q.dialogueDone]) {
        expect(Object.hasOwn(DIALOGUE, node), `${id} -> ${node}`).toBe(true);
      }
    }
  });

  it('offers each quest from exactly one dialogue choice', () => {
    for (const id of QUEST_IDS) {
      const offers = Object.values(DIALOGUE)
        .flatMap((n) => n.choices ?? [])
        .filter((c) => c.offers === id);
      expect(offers, `${id} is offered ${offers.length} times`).toHaveLength(1);
    }
  });

  it('attributes every node to a real NPC and a real portrait', () => {
    for (const [id, node] of Object.entries(DIALOGUE)) {
      expect(NPC_IDS, id).toContain(node.speaker);
      if (node.portrait !== undefined) expect(isSprite(node.portrait), id).toBe(true);
    }
  });
});

// ===========================================================================
// Museum
// ===========================================================================

describe('museum bundles', () => {
  it('defines all 8 with real icons', () => {
    expect(Object.keys(BUNDLES).sort()).toEqual([...BUNDLE_IDS].sort());
    for (const id of BUNDLE_IDS) expect(isSprite(BUNDLES[id].icon), id).toBe(true);
  });

  it('fills every slot with a real, distinct item', () => {
    for (const id of BUNDLE_IDS) {
      const slots = BUNDLES[id].slots;
      expect(slots.length, id).toBeGreaterThan(0);
      expect(new Set(slots).size, `${id} has duplicate slots`).toBe(slots.length);
      for (const item of slots) expect(ITEMS.has(item), `${id}: ${item}`).toBe(true);
    }
  });

  it('rewards every bundle', () => {
    for (const id of BUNDLE_IDS) expectValidRewards(BUNDLES[id].rewards, id);
  });

  it('awards the museum seal for completing the archaeology bundle', () => {
    const items = BUNDLES.bundle_archaeology.rewards
      .filter((r) => r.r === 'item')
      .map((r) => (r.r === 'item' ? r.item : ''));
    expect(items).toContain('seal_museum');
  });
});

describe('archaeology: the pity guarantee', () => {
  it('defines all 10 finds with real sprites and real biomes', () => {
    expect(Object.keys(ARCHAEOLOGY).sort()).toEqual([...ARCHAEOLOGY_ITEM_IDS].sort());
    for (const id of ARCHAEOLOGY_ITEM_IDS) {
      const d = ARCHAEOLOGY[id];
      expect(isSprite(d.sprite), id).toBe(true);
      expect(d.biomes.length, id).toBeGreaterThan(0);
      for (const b of d.biomes) expect(BIOME_IDS, id).toContain(b);
      expect(d.value, id).toBeGreaterThan(0);
      expect(['dig', 'fish'], id).toContain(d.source);
    }
  });

  it('keeps every pity ceiling finite, positive and reachable in one session', () => {
    for (const id of ARCHAEOLOGY_ITEM_IDS) {
      const { pityAt, baseChance, rampPerAttempt } = ARCHAEOLOGY[id];
      expect(Number.isFinite(pityAt), id).toBe(true);
      expect(Number.isInteger(pityAt), id).toBe(true);
      expect(pityAt, id).toBeGreaterThan(0);
      expect(pityAt, `${id} pity is too far away to feel like a floor`).toBeLessThanOrEqual(100);
      expect(baseChance, id).toBeGreaterThan(0);
      expect(rampPerAttempt, id).toBeGreaterThan(0);
    }
  });

  it('grants at the pity attempt with certainty', () => {
    for (const id of ARCHAEOLOGY_ITEM_IDS) {
      const d = ARCHAEOLOGY[id];
      expect(archaeologyChance(d, d.pityAt)).toBe(1);
      expect(archaeologyChance(d, d.pityAt - 1)).toBeLessThan(1);
    }
  });

  it('improves the odds on every failed attempt', () => {
    for (const id of ARCHAEOLOGY_ITEM_IDS) {
      const d = ARCHAEOLOGY[id];
      for (let k = 1; k < d.pityAt; k++) {
        expect(archaeologyChance(d, k), `${id} at ${k}`).toBeGreaterThan(archaeologyChance(d, k - 1));
      }
    }
  });

  it('Monte-Carlos 5000 players per item: 100% acquisition by pityAt', () => {
    const PLAYERS = 5000;
    for (const id of ARCHAEOLOGY_ITEM_IDS) {
      const d = ARCHAEOLOGY[id];
      const rand = mulberry32(0x5eed + id.length * 7919);
      let total = 0;
      let worst = 0;
      for (let p = 0; p < PLAYERS; p++) {
        let attempts = 0;
        for (;;) {
          const got = rand() < archaeologyChance(d, attempts);
          attempts += 1;
          if (got) break;
        }
        expect(attempts, `${id} exceeded its pity ceiling`).toBeLessThanOrEqual(d.pityAt + 1);
        total += attempts;
        if (attempts > worst) worst = attempts;
      }
      const mean = total / PLAYERS;
      // Pity is a floor under bad luck, not the expected path.
      expect(mean, `${id} mean ${mean.toFixed(1)} vs pity ${d.pityAt}`).toBeLessThan(d.pityAt * 0.6);
      expect(worst, `${id} worst case`).toBeLessThanOrEqual(d.pityAt + 1);
    }
  });
});

// ===========================================================================
// Dungeons and shrines
// ===========================================================================

describe('dungeons', () => {
  it('defines all 4 with real biomes, tilesets and enemies', () => {
    expect(Object.keys(DUNGEONS).sort()).toEqual([...DUNGEON_IDS].sort());
    for (const id of DUNGEON_IDS) {
      const d = DUNGEONS[id];
      expect(BIOME_IDS, id).toContain(d.biome);
      expect(Object.hasOwn(TILESETS, d.tileset), `${id} -> ${d.tileset}`).toBe(true);
      expect(d.depth, id).toBeGreaterThan(0);
      expect(d.music.length, id).toBeGreaterThan(0);
      expect(d.enemies.length, id).toBeGreaterThan(0);
      for (const e of d.enemies) expect(ENEMY_IDS, `${id}: ${e}`).toContain(e);
    }
  });

  it('names a real boss, or none at all', () => {
    for (const id of DUNGEON_IDS) {
      const boss = DUNGEONS[id].boss;
      if (boss === null) continue;
      expect(BOSS_IDS, id).toContain(boss);
    }
    expect(DUNGEONS.skull_maze.boss).toBeNull();
  });

  it('awards a seal, a rod and a heart container from every dungeon', () => {
    for (const id of DUNGEON_IDS) {
      expectValidRewards(DUNGEONS[id].rewards, id);
      const items = DUNGEONS[id].rewards
        .filter((r) => r.r === 'item')
        .map((r) => (r.r === 'item' ? r.item : ''));
      expect(items.some((i) => i.startsWith('seal_')), `${id} awards no seal`).toBe(true);
      expect(items.some((i) => i.startsWith('rod_')), `${id} awards no rod`).toBe(true);
      expect(items, `${id} awards no heart container`).toContain('heart_container');
    }
  });

  it('places only real puzzles inside', () => {
    for (const id of DUNGEON_IDS) {
      expect(DUNGEONS[id].puzzles.length, id).toBeGreaterThan(0);
      for (const p of DUNGEONS[id].puzzles) {
        expect(PUZZLE_IDS, `${id}: ${p}`).toContain(p);
        expect(Object.hasOwn(PUZZLES, p), id).toBe(true);
      }
    }
  });
});

describe('shrines', () => {
  it('places exactly one shrine on each of the five grid biomes', () => {
    expect(SHRINES).toHaveLength(5);
    expect(SHRINES.map((s) => s.biome).sort()).toEqual([...GRID_BIOME_IDS].sort());
    expect(new Set(SHRINES.map((s) => s.id)).size).toBe(5);
  });

  it('gives every shrine a real sprite and a weighted blessing table', () => {
    for (const s of SHRINES) {
      expect(isSprite(s.sprite), s.id).toBe(true);
      expect(s.blessings.length, s.id).toBeGreaterThanOrEqual(3);
      for (const b of s.blessings) {
        expect(b.weight, s.id).toBeGreaterThan(0);
        expectValidRewards(b.rewards, s.id);
      }
    }
  });

  it('caps cooldown growth — shrines must stay repeatable', () => {
    // Unbounded growth is what made shrines single-use in the original.
    for (const s of SHRINES) {
      expect(s.baseCooldownTicks, s.id).toBeGreaterThan(0);
      expect(s.cooldownGrowth, s.id).toBeGreaterThan(1);
      expect(s.cooldownCapTicks, s.id).toBeGreaterThan(s.baseCooldownTicks);
      for (const uses of [0, 1, 5, 20, 100, 10_000]) {
        const cd = shrineCooldownTicks(s, uses);
        expect(cd, `${s.id} at ${uses} uses`).toBeLessThanOrEqual(s.cooldownCapTicks);
        expect(cd, `${s.id} at ${uses} uses`).toBeGreaterThanOrEqual(s.baseCooldownTicks);
      }
    }
  });

  it('reaches the cap within a reasonable number of visits', () => {
    for (const s of SHRINES) {
      const ratio = s.cooldownCapTicks / s.baseCooldownTicks;
      const visits = Math.ceil(Math.log(ratio) / Math.log(s.cooldownGrowth));
      expect(visits, `${s.id} takes ${visits} visits to cap`).toBeLessThanOrEqual(30);
    }
  });
});
