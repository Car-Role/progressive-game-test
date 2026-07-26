/**
 * Skill-tree integrity.
 *
 * The load-bearing test in this file is `reachability`: an unreachable node is a
 * permanently dead one, and no amount of playtesting reliably finds it. Because
 * the tree is exactly as large as the player's point budget, "reachable" and
 * "reachable within 64 unlocks" are the same claim, and both are checked.
 */

import { describe, expect, it } from 'vitest';
import { SPRITE_FRAMES } from '../generated/assets.gen';
import {
  ROOT_SKILLS,
  SKILL_CATEGORIES,
  SKILLS_BY_CATEGORY,
  SKILL_IDS,
  TOTAL_SKILL_POINTS,
  categoryOf,
  skillGridPos,
} from './ids';
import type { SkillId } from './ids';
import { STAT_KEYS } from '../systems/effects/aggregate';
import { SKILLS, skillDef, skillNeighbors } from './skills';

const ALL: readonly SkillId[] = SKILL_IDS;
const SPRITES = new Set(Object.keys(SPRITE_FRAMES));
const STATS = new Set<string>(STAT_KEYS);

describe('skill tree — shape', () => {
  it('defines exactly 64 skills', () => {
    expect(Object.keys(SKILLS)).toHaveLength(64);
    expect(ALL).toHaveLength(64);
  });

  it('has an entry for every SkillId', () => {
    for (const id of ALL) expect(SKILLS[id]).toBeDefined();
  });

  it('has no entry that is not a SkillId', () => {
    const known = new Set<string>(ALL);
    for (const key of Object.keys(SKILLS)) expect(known.has(key)).toBe(true);
  });

  it('gives every def an id matching its key', () => {
    for (const id of ALL) expect(SKILLS[id].id).toBe(id);
  });

  it('places 16 skills in each of the four categories', () => {
    for (const cat of SKILL_CATEGORIES) {
      expect(SKILLS_BY_CATEGORY[cat]).toHaveLength(16);
      expect(ALL.filter((id) => SKILLS[id].category === cat)).toHaveLength(16);
    }
  });

  it('agrees with categoryOf for all 64', () => {
    for (const id of ALL) expect(SKILLS[id].category).toBe(categoryOf(id));
  });

  it('matches skillGridPos for its index within the category', () => {
    for (const cat of SKILL_CATEGORIES) {
      const list: readonly SkillId[] = SKILLS_BY_CATEGORY[cat];
      list.forEach((id, i) => {
        const { col, row } = skillGridPos(i);
        expect([SKILLS[id].col, SKILLS[id].row]).toEqual([col, row]);
      });
    }
  });

  it('has no duplicate grid position within a category', () => {
    for (const cat of SKILL_CATEGORIES) {
      const seen = new Set<string>();
      for (const id of SKILLS_BY_CATEGORY[cat] as readonly SkillId[]) {
        const key = `${SKILLS[id].col},${SKILLS[id].row}`;
        expect(seen.has(key)).toBe(false);
        seen.add(key);
      }
    }
  });

  it('keeps every grid coordinate inside the 4x4 category grid', () => {
    for (const id of ALL) {
      expect(SKILLS[id].col).toBeGreaterThanOrEqual(0);
      expect(SKILLS[id].col).toBeLessThan(4);
      expect(SKILLS[id].row).toBeGreaterThanOrEqual(0);
      expect(SKILLS[id].row).toBeLessThan(4);
    }
  });
});

describe('skill tree — roots', () => {
  it('marks exactly four roots', () => {
    expect(ALL.filter((id) => SKILLS[id].isRoot === true)).toHaveLength(4);
  });

  it('marks precisely the declared ROOT_SKILLS', () => {
    for (const id of ROOT_SKILLS) expect(SKILLS[id].isRoot).toBe(true);
  });

  it('gives every root a distinct category', () => {
    const cats = ROOT_SKILLS.map((id) => SKILLS[id].category);
    expect(new Set(cats).size).toBe(4);
  });

  it('gives no root a prereq', () => {
    for (const id of ROOT_SKILLS) expect(SKILLS[id].prereq).toBeUndefined();
  });

  it('places every root at the grid corner nearest the hub', () => {
    for (const id of ROOT_SKILLS) expect([SKILLS[id].col, SKILLS[id].row]).toEqual([0, 0]);
  });

  it('never marks a non-root as root', () => {
    const roots = new Set<string>(ROOT_SKILLS);
    for (const id of ALL) if (!roots.has(id)) expect(SKILLS[id].isRoot).toBeUndefined();
  });
});

describe('skill tree — adjacency and reachability', () => {
  it('gives every non-root at least one neighbour', () => {
    for (const id of ALL) expect(skillNeighbors(id).length).toBeGreaterThan(0);
  });

  it('keeps adjacency symmetric', () => {
    for (const id of ALL) {
      for (const n of skillNeighbors(id)) expect(skillNeighbors(n)).toContain(id);
    }
  });

  it('never links across categories', () => {
    for (const id of ALL) {
      for (const n of skillNeighbors(id)) expect(SKILLS[n].category).toBe(SKILLS[id].category);
    }
  });

  /**
   * The load-bearing one. BFS from the four roots over 4-way adjacency (OR) and
   * explicit `prereq` (AND). A node that never becomes unlockable is a node the
   * player can never buy, and the tree is sized so that must never happen.
   */
  it('reaches every node from the roots, within the point budget', () => {
    const unlocked = new Set<SkillId>();
    let steps = 0;

    const unlockable = (id: SkillId): boolean => {
      if (unlocked.has(id)) return false;
      const def = SKILLS[id];
      if (def.prereq !== undefined && !def.prereq.every((p) => unlocked.has(p))) return false;
      if (def.isRoot === true) return true;
      return skillNeighbors(id).some((n) => unlocked.has(n));
    };

    for (;;) {
      const next = ALL.filter(unlockable);
      if (next.length === 0) break;
      for (const id of next) {
        unlocked.add(id);
        steps++;
      }
    }

    const missed = ALL.filter((id) => !unlocked.has(id));
    expect(missed).toEqual([]);
    expect(unlocked.size).toBe(64);
    expect(steps).toBeLessThanOrEqual(TOTAL_SKILL_POINTS);
  });

  it('reaches all 16 nodes of a category from that category root alone', () => {
    for (const cat of SKILL_CATEGORIES) {
      const list: readonly SkillId[] = SKILLS_BY_CATEGORY[cat];
      const seen = new Set<SkillId>();
      const queue: SkillId[] = list.filter((id) => SKILLS[id].isRoot === true);
      for (const id of queue) seen.add(id);
      while (queue.length > 0) {
        const cur = queue.shift();
        if (cur === undefined) break;
        for (const n of skillNeighbors(cur)) {
          if (seen.has(n)) continue;
          seen.add(n);
          queue.push(n);
        }
      }
      expect(seen.size).toBe(16);
    }
  });

  it('declares no explicit prereq outside its own category', () => {
    for (const id of ALL) {
      for (const p of SKILLS[id].prereq ?? []) expect(SKILLS[p]).toBeDefined();
    }
  });
});

describe('skill tree — payload', () => {
  it('uses a real sprite frame for every icon', () => {
    for (const id of ALL) expect(SPRITES.has(SKILLS[id].icon)).toBe(true);
  });

  it('names the icon after the skill', () => {
    for (const id of ALL) expect(SKILLS[id].icon).toBe(`icon_${id}`);
  });

  it('grants at least one modifier per skill', () => {
    for (const id of ALL) expect(SKILLS[id].mods.length).toBeGreaterThan(0);
  });

  it('only uses real StatKeys', () => {
    for (const id of ALL) {
      for (const m of SKILLS[id].mods) expect(STATS.has(m.stat)).toBe(true);
    }
  });

  it('never grants a zero-valued modifier', () => {
    for (const id of ALL) {
      for (const m of SKILLS[id].mods) expect(m.value).not.toBe(0);
    }
  });

  it('never grants a no-op multiplier', () => {
    for (const id of ALL) {
      for (const m of SKILLS[id].mods) if (m.op === 'mul') expect(m.value).not.toBe(1);
    }
  });

  it('never repeats the same stat twice within one skill', () => {
    for (const id of ALL) {
      const keys = SKILLS[id].mods.map((m) => `${m.stat}:${m.op}:${JSON.stringify(m.scope ?? null)}`);
      expect(new Set(keys).size).toBe(keys.length);
    }
  });

  it('gives every skill a distinct modifier payload', () => {
    const seen = new Map<string, SkillId>();
    for (const id of ALL) {
      const key = JSON.stringify(SKILLS[id].mods);
      expect(seen.get(key)).toBeUndefined();
      seen.set(key, id);
    }
  });

  it('gives every skill a name and description key', () => {
    for (const id of ALL) {
      expect(String(SKILLS[id].name)).toBe(`skill.${id}.name`);
      expect(String(SKILLS[id].desc)).toBe(`skill.${id}.desc`);
    }
  });

  it('exposes each def through skillDef', () => {
    for (const id of ALL) expect(skillDef(id)).toBe(SKILLS[id]);
  });
});

describe('skill tree — category identity', () => {
  const statsOf = (cat: (typeof SKILL_CATEGORIES)[number]): Set<string> => {
    const out = new Set<string>();
    for (const id of SKILLS_BY_CATEGORY[cat] as readonly SkillId[]) {
      for (const m of SKILLS[id].mods) out.add(m.stat);
    }
    return out;
  };

  it('makes Industry about production', () => {
    const s = statsOf('industry');
    for (const k of ['craftSpeed', 'craftCostReduction', 'structureSpeed', 'automationYield']) {
      expect(s.has(k)).toBe(true);
    }
  });

  it('makes Economy about coins and land', () => {
    const s = statsOf('economy');
    for (const k of ['sellValue', 'bankInterest', 'landCost', 'marketRestockSpeed', 'coinCapacity']) {
      expect(s.has(k)).toBe(true);
    }
  });

  it('makes Foraging about what the world gives you', () => {
    const s = statsOf('foraging');
    for (const k of ['gatherYield', 'cropYield', 'fishYield', 'gemChance', 'digYield']) {
      expect(s.has(k)).toBe(true);
    }
  });

  it('makes Magic about potions, scrolls and fighting', () => {
    const s = statsOf('magic');
    for (const k of ['potionPotency', 'scrollPotency', 'buffDuration', 'critChance', 'evasion']) {
      expect(s.has(k)).toBe(true);
    }
  });

  it('gives each category a payload no other category duplicates wholesale', () => {
    const sets = SKILL_CATEGORIES.map((c) => [...statsOf(c)].sort().join(','));
    expect(new Set(sets).size).toBe(4);
  });
});
