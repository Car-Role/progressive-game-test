import { describe, expect, it, beforeEach } from 'vitest';
import {
  aggregate,
  collectSources,
  cumulativePerks,
  effectiveStats,
  explainStat,
  formatModifier,
  setDefLookup,
  statValue,
  STAT_KEYS,
  STAT_META,
  type DefLookup,
  type ModifierSource,
} from './aggregate';
import type { Condition, EvalContext, Modifier, StatKey } from '../../data/schema/effects';
import { createGameState } from '../../state/createState';
import { asPlayerId } from '../../core/types';
import { BALANCE } from '../../data/balance';
import { PICKAXE_CHAIN, TOOL_CHAINS, type ToolChainName } from '../../data/ids';
import type { ItemId, SkillId } from '../../data/ids';

const P1 = asPlayerId('p1');
const yes = (): boolean => true;
const no = (): boolean => false;

const src = (label: string, ...mods: Modifier[]): ModifierSource => ({ label, mods });

// A lookup built from plain fixtures. The whole point of the DefLookup
// inversion: the engine is exercised before the content tables exist.
function fixtureLookup(over: Partial<DefLookup> = {}): DefLookup {
  return {
    skill: () => undefined,
    tool: () => undefined,
    accessory: () => undefined,
    ...over,
  };
}

beforeEach(() => {
  setDefLookup(fixtureLookup());
});

describe('composition order', () => {
  it('applies every add before every mul', () => {
    // add-then-mul: (1 + 1) * 2 = 4. Any other order gives a different number:
    // mul-then-add would be 1*2 + 1 = 3.
    const out = aggregate(
      [src('a', { stat: 'gatherYield', op: 'mul', value: 2 }), src('b', { stat: 'gatherYield', op: 'add', value: 1 })],
      { gatherYield: 1 },
      {},
      yes,
    );
    expect(out.gatherYield).toBe(4);
  });

  it('sums all adds and multiplies all muls', () => {
    const out = aggregate(
      [
        src('a', { stat: 'attackDamage', op: 'add', value: 5 }, { stat: 'attackDamage', op: 'mul', value: 2 }),
        src('b', { stat: 'attackDamage', op: 'add', value: 5 }, { stat: 'attackDamage', op: 'mul', value: 3 }),
      ],
      { attackDamage: 10 },
      {},
      yes,
    );
    expect(out.attackDamage).toBe((10 + 5 + 5) * 6);
  });

  it('clamps after mul, so a cap multipliers could exceed still holds', () => {
    const out = aggregate(
      [src('a', { stat: 'critChance', op: 'add', value: 0.4 }, { stat: 'critChance', op: 'mul', value: 10 }, { stat: 'critChance', op: 'max', value: 0.5 })],
      { critChance: 0 },
      {},
      yes,
    );
    // Clamping before mul would give 0.5 * 10 = 5.
    expect(out.critChance).toBe(0.5);
  });

  it('max is an upper bound', () => {
    const out = aggregate([src('a', { stat: 'toolPower', op: 'add', value: 100 }, { stat: 'toolPower', op: 'max', value: 9 })], {}, {}, yes);
    expect(out.toolPower).toBe(9);
  });

  it('min is a lower bound', () => {
    const out = aggregate([src('a', { stat: 'toolPower', op: 'min', value: 7 })], { toolPower: 1 }, {}, yes);
    expect(out.toolPower).toBe(7);
  });

  it('takes the strongest floor and the strongest cap', () => {
    const out = aggregate(
      [
        src('a', { stat: 'toolPower', op: 'min', value: 3 }, { stat: 'toolPower', op: 'min', value: 6 }),
        src('b', { stat: 'toolPower', op: 'max', value: 50 }, { stat: 'toolPower', op: 'max', value: 20 }),
      ],
      { toolPower: 100 },
      {},
      yes,
    );
    expect(out.toolPower).toBe(20);
  });

  it('resolves a contradictory clamp pair in favour of the floor', () => {
    const out = aggregate(
      [src('a', { stat: 'toolPower', op: 'min', value: 10 }, { stat: 'toolPower', op: 'max', value: 2 })],
      { toolPower: 5 },
      {},
      yes,
    );
    expect(out.toolPower).toBe(10);
  });

  it('set beats add, mul and both clamps', () => {
    const out = aggregate(
      [
        src('a',
          { stat: 'attackDamage', op: 'add', value: 100 },
          { stat: 'attackDamage', op: 'mul', value: 100 },
          { stat: 'attackDamage', op: 'min', value: 500 },
          { stat: 'attackDamage', op: 'max', value: 1 },
          { stat: 'attackDamage', op: 'set', value: 42 },
        ),
      ],
      { attackDamage: 7 },
      {},
      yes,
    );
    expect(out.attackDamage).toBe(42);
  });

  it('lets the last set win, in source order', () => {
    const out = aggregate(
      [src('a', { stat: 'maxHealth', op: 'set', value: 1 }), src('b', { stat: 'maxHealth', op: 'set', value: 2 })],
      {},
      {},
      yes,
    );
    expect(out.maxHealth).toBe(2);
  });

  it('statValue agrees with aggregate on every op combination', () => {
    const sources = [
      src('a', { stat: 'gatherYield', op: 'add', value: 0.5 }, { stat: 'gatherYield', op: 'mul', value: 3 }),
      src('b', { stat: 'gatherYield', op: 'max', value: 4 }),
    ];
    expect(statValue(sources, 'gatherYield', 1, {}, yes)).toBe(aggregate(sources, { gatherYield: 1 }, {}, yes).gatherYield);
  });
});

describe('base values and neutrals', () => {
  it('returns base unchanged for empty sources', () => {
    const out = aggregate([], { maxHealth: 100, gatherYield: 1 }, {}, yes);
    expect(out.maxHealth).toBe(100);
    expect(out.gatherYield).toBe(1);
  });

  it('fills every stat key with its declared neutral when base is empty', () => {
    const out = aggregate([], {}, {}, yes);
    for (const k of STAT_KEYS) expect(out[k]).toBe(STAT_META[k].neutral);
  });

  it('gives every stat key a value', () => {
    const out = aggregate([], {}, {}, yes);
    expect(Object.keys(out)).toHaveLength(STAT_KEYS.length);
  });
});

describe('conditions', () => {
  it('includes a modifier whose when passes', () => {
    const c: Condition = { c: 'isNight' };
    const out = aggregate([src('a', { stat: 'toolPower', op: 'add', value: 5, when: [c] })], {}, {}, yes);
    expect(out.toolPower).toBe(5);
  });

  it('excludes a modifier whose when fails', () => {
    const c: Condition = { c: 'isNight' };
    const out = aggregate([src('a', { stat: 'toolPower', op: 'add', value: 5, when: [c] })], {}, {}, no);
    expect(out.toolPower).toBe(0);
  });

  it('requires every condition in when', () => {
    const conds: Condition[] = [{ c: 'isNight' }, { c: 'level', min: 5 }];
    let calls = 0;
    const evalCond = (): boolean => {
      calls += 1;
      return calls === 1;
    };
    const out = aggregate([src('a', { stat: 'toolPower', op: 'add', value: 5, when: conds })], {}, {}, evalCond);
    expect(out.toolPower).toBe(0);
  });
});

describe('scope matching', () => {
  const mod: Modifier = { stat: 'gatherYield', op: 'add', value: 0.5, scope: { node: ['tree'] } };

  it('matches when ctx names a scoped node', () => {
    const ctx: EvalContext = { node: 'tree' };
    expect(aggregate([src('a', mod)], { gatherYield: 1 }, ctx, yes).gatherYield).toBe(1.5);
  });

  it('does not match a different node', () => {
    const ctx: EvalContext = { node: 'rock' };
    expect(aggregate([src('a', mod)], { gatherYield: 1 }, ctx, yes).gatherYield).toBe(1);
  });

  it('does NOT match when ctx omits the scoped field', () => {
    expect(aggregate([src('a', mod)], { gatherYield: 1 }, {}, yes).gatherYield).toBe(1);
  });

  it('an absent scope matches every ctx', () => {
    const unscoped: Modifier = { stat: 'gatherYield', op: 'add', value: 0.5 };
    expect(aggregate([src('a', unscoped)], { gatherYield: 1 }, {}, yes).gatherYield).toBe(1.5);
    expect(aggregate([src('a', unscoped)], { gatherYield: 1 }, { node: 'rock' }, yes).gatherYield).toBe(1.5);
  });

  it('requires every declared scope field to match', () => {
    const both: Modifier = { stat: 'gatherYield', op: 'add', value: 1, scope: { node: ['tree'], biome: ['grass'] } };
    expect(aggregate([src('a', both)], { gatherYield: 1 }, { node: 'tree' }, yes).gatherYield).toBe(1);
    expect(aggregate([src('a', both)], { gatherYield: 1 }, { node: 'tree', biome: 'grass' }, yes).gatherYield).toBe(2);
  });

  it('matches on item, enemy, structure and biome scopes too', () => {
    const m = (scope: Modifier['scope']): ModifierSource => src('a', { stat: 'toolPower', op: 'add', value: 1, scope });
    expect(aggregate([m({ item: ['wood'] as ItemId[] })], {}, { item: 'wood' as ItemId }, yes).toolPower).toBe(1);
    expect(aggregate([m({ enemy: ['slime'] })], {}, { enemy: 'slime' }, yes).toolPower).toBe(1);
    expect(aggregate([m({ structure: ['furnace'] })], {}, { structure: 'furnace' }, yes).toolPower).toBe(1);
    expect(aggregate([m({ biome: ['desert'] })], {}, { biome: 'desert' }, yes).toolPower).toBe(1);
    expect(aggregate([m({ enemy: ['slime'] })], {}, { enemy: 'demon' }, yes).toolPower).toBe(0);
  });
});

describe('determinism', () => {
  const sources: ModifierSource[] = [
    src('a', { stat: 'gatherYield', op: 'add', value: 0.1 }),
    src('b', { stat: 'gatherYield', op: 'mul', value: 1.5 }),
    src('c', { stat: 'gatherYield', op: 'add', value: 0.4 }),
    src('d', { stat: 'gatherYield', op: 'mul', value: 2 }),
    src('e', { stat: 'gatherYield', op: 'max', value: 100 }),
    src('f', { stat: 'attackDamage', op: 'add', value: 3 }),
  ];

  it('is invariant under source permutation (multiplayer convergence)', () => {
    const reference = aggregate(sources, { gatherYield: 1 }, {}, yes);
    // Deterministic rotations rather than a random shuffle: a seeded shuffle
    // would need the world RNG, and rotations already break every ordering.
    for (let rot = 1; rot < sources.length; rot++) {
      const rotated = [...sources.slice(rot), ...sources.slice(0, rot)];
      expect(aggregate(rotated, { gatherYield: 1 }, {}, yes)).toEqual(reference);
    }
    const reversed = [...sources].reverse();
    expect(aggregate(reversed, { gatherYield: 1 }, {}, yes)).toEqual(reference);
  });

  it('produces identical results on repeated calls', () => {
    expect(aggregate(sources, {}, {}, yes)).toEqual(aggregate(sources, {}, {}, yes));
  });
});

describe('cumulative tool perks', () => {
  // A fixture chain over the real PICKAXE_CHAIN: each tier introduces one perk.
  const perkOf = (tier: number): Modifier => ({ stat: 'toolPower', op: 'add', value: tier + 1 });
  const toolLookup: DefLookup = fixtureLookup({
    tool: (id) => {
      const tier = PICKAXE_CHAIN.indexOf(id as (typeof PICKAXE_CHAIN)[number]);
      return tier < 0 ? undefined : { chain: 'pickaxe', tier, perks: [perkOf(tier)] };
    },
  });

  it("tier N's resolved perks are a superset of tier N-1's, for every tier", () => {
    let previous: string[] = [];
    for (let tier = 0; tier < PICKAXE_CHAIN.length; tier++) {
      const id = PICKAXE_CHAIN[tier];
      expect(id).toBeDefined();
      if (id === undefined) continue;
      const resolved = cumulativePerks(id, toolLookup).map((m) => JSON.stringify(m));
      for (const p of previous) expect(resolved).toContain(p);
      expect(resolved).toHaveLength(tier + 1);
      previous = resolved;
    }
  });

  it('sums every inherited tier into toolPower', () => {
    const top = PICKAXE_CHAIN[PICKAXE_CHAIN.length - 1];
    expect(top).toBeDefined();
    if (top === undefined) return;
    const mods = cumulativePerks(top, toolLookup);
    const total = mods.reduce((acc, m) => acc + m.value, 0);
    // 1 + 2 + ... + 10
    expect(total).toBe((PICKAXE_CHAIN.length * (PICKAXE_CHAIN.length + 1)) / 2);
  });

  it('never loses a perk on upgrade for any chain', () => {
    for (const name of Object.keys(TOOL_CHAINS) as ToolChainName[]) {
      const chain: readonly ItemId[] = TOOL_CHAINS[name];
      const l = fixtureLookup({
        tool: (id) => {
          const tier = chain.indexOf(id);
          return tier < 0 ? undefined : { chain: name, tier, perks: [{ stat: 'gatherYield', op: 'add', value: tier }] };
        },
      });
      for (let tier = 1; tier < chain.length; tier++) {
        const lowId = chain[tier - 1];
        const highId = chain[tier];
        if (lowId === undefined || highId === undefined) continue;
        const low = cumulativePerks(lowId, l).length;
        const high = cumulativePerks(highId, l).length;
        expect(high).toBeGreaterThan(low);
      }
    }
  });

  it('returns nothing for an unknown tool', () => {
    expect(cumulativePerks('wood' as ItemId, toolLookup)).toEqual([]);
  });

  it('tolerates a tier index beyond the chain', () => {
    const l = fixtureLookup({ tool: () => ({ chain: 'axe', tier: 99, perks: [{ stat: 'toolPower', op: 'add', value: 1 }] }) });
    expect(cumulativePerks('axe_basic' as ItemId, l).length).toBeGreaterThan(0);
  });
});

describe('collectSources', () => {
  it('is empty for an unknown player', () => {
    const s = createGameState(1);
    expect(collectSources(s, asPlayerId('nobody'))).toEqual([]);
  });

  it('includes unlocked skills only', () => {
    const s = createGameState(1);
    setDefLookup(
      fixtureLookup({
        skill: (id: SkillId) => ({ mods: [{ stat: 'toolPower', op: 'add', value: id === 'mining' ? 3 : 1 }] }),
      }),
    );
    expect(collectSources(s, P1)).toHaveLength(0);
    const p = s.players[P1];
    expect(p).toBeDefined();
    if (p === undefined) return;
    p.skills.push('mining');
    const sources = collectSources(s, P1);
    expect(sources).toHaveLength(1);
    expect(sources[0]?.label).toContain('mining');
  });

  it('includes cumulative perks of equipped tools', () => {
    const s = createGameState(1);
    setDefLookup(
      fixtureLookup({
        tool: (id) => {
          const tier = PICKAXE_CHAIN.indexOf(id as (typeof PICKAXE_CHAIN)[number]);
          return tier < 0 ? undefined : { chain: 'pickaxe', tier, perks: [{ stat: 'toolPower', op: 'add', value: 1 }] };
        },
      }),
    );
    const p = s.players[P1];
    if (p === undefined) return;
    p.gear.pickaxe = 'pickaxe_bone';
    const found = collectSources(s, P1).find((x) => x.label === 'pickaxe_bone');
    expect(found?.mods).toHaveLength(3);
  });

  it('applies accessory mods when equipped', () => {
    const s = createGameState(1);
    setDefLookup(
      fixtureLookup({ accessory: (id) => (id === 'gloves_steel' ? { mods: [{ stat: 'gatherSpeed', op: 'add', value: 0.2 }] } : undefined) }),
    );
    const p = s.players[P1];
    if (p === undefined) return;
    p.gear.gloves = 'gloves_steel';
    expect(effectiveStats(s, P1).gatherSpeed).toBeCloseTo(1.2);
  });

  it('applies an accessory set bonus only when the whole set is worn', () => {
    const s = createGameState(1);
    setDefLookup(
      fixtureLookup({
        accessory: (id) =>
          id === 'gloves_void'
            ? {
                mods: [{ stat: 'toolPower', op: 'add', value: 1 }],
                setWith: ['gloves_void', 'boots_void'],
                setBonus: [{ stat: 'toolPower', op: 'add', value: 10 }],
              }
            : undefined,
      }),
    );
    const p = s.players[P1];
    if (p === undefined) return;
    p.gear.gloves = 'gloves_void';
    expect(effectiveStats(s, P1).toolPower).toBe(1);
    p.gear.boots = 'boots_void';
    expect(effectiveStats(s, P1).toolPower).toBe(11);
  });

  it('gates accessory mods on the accessory-level when', () => {
    const s = createGameState(1);
    setDefLookup(
      fixtureLookup({
        accessory: (id) =>
          id === 'boots_void' ? { mods: [{ stat: 'evasion', op: 'add', value: 0.5 }], when: [{ c: 'isNight' }] } : undefined,
      }),
    );
    const p = s.players[P1];
    if (p === undefined) return;
    p.gear.boots = 'boots_void';
    s.world.timeOfDay = 0.25;
    expect(effectiveStats(s, P1).evasion).toBe(0);
    s.world.timeOfDay = 0.9;
    expect(effectiveStats(s, P1).evasion).toBe(0.5);
  });

  it('includes active buffs', () => {
    const s = createGameState(1);
    const p = s.players[P1];
    if (p === undefined) return;
    p.buffs.push({ tag: 'potion', mods: [{ stat: 'moveSpeed', op: 'mul', value: 1.5 }], expiresAt: s.world.tick, source: 'Speed Potion' });
    const sources = collectSources(s, P1);
    expect(sources.some((x) => x.label === 'Speed Potion')).toBe(true);
    expect(effectiveStats(s, P1).moveSpeed).toBeCloseTo(1.5);
  });

  it('applies the prestige multiplier to gatherYield and xpGain', () => {
    const s = createGameState(1);
    const p = s.players[P1];
    if (p === undefined) return;
    p.prestige = 2;
    const expected = 1 + BALANCE.prestige.bonusPerLevel * 2;
    const out = effectiveStats(s, P1);
    expect(out.gatherYield).toBeCloseTo(expected);
    expect(out.xpGain).toBeCloseTo(expected);
  });

  it('omits the prestige source at prestige 0', () => {
    const s = createGameState(1);
    expect(collectSources(s, P1).some((x) => x.label.startsWith('Prestige'))).toBe(false);
  });

  it('seeds base stats from player state', () => {
    const s = createGameState(1);
    const p = s.players[P1];
    if (p === undefined) return;
    p.maxHealthBase = 175;
    expect(effectiveStats(s, P1).maxHealth).toBe(175);
    expect(effectiveStats(s, P1).critChance).toBe(BALANCE.combat.baseCritChance);
  });

  it('returns neutral stats for a missing player', () => {
    const s = createGameState(1);
    const out = effectiveStats(s, asPlayerId('ghost'));
    expect(out.gatherYield).toBe(1);
    expect(out.maxHealth).toBe(0);
  });
});

describe('formatModifier', () => {
  it('formats a percent-of-base add as a percentage', () => {
    expect(formatModifier({ stat: 'gatherYield', op: 'add', value: 0.15 })).toBe('+15% Gather Yield');
  });

  it('formats a flat add', () => {
    expect(formatModifier({ stat: 'maxHealth', op: 'add', value: 2 })).toBe('+2 Max Health');
  });

  it('formats a mul as a multiplier', () => {
    expect(formatModifier({ stat: 'attackSpeed', op: 'mul', value: 1.25 })).toBe('Attack Speed ×1.25');
  });

  it('formats a negative add with its sign', () => {
    expect(formatModifier({ stat: 'maxHealth', op: 'add', value: -2 })).toBe('-2 Max Health');
    expect(formatModifier({ stat: 'buyCost', op: 'add', value: -0.2 })).toBe('-20% Buy Cost');
  });

  it('formats a multiplier-unit add', () => {
    expect(formatModifier({ stat: 'critDamage', op: 'add', value: 0.5 })).toBe('+0.5× Crit Damage');
  });

  it('formats clamps and set', () => {
    expect(formatModifier({ stat: 'critChance', op: 'min', value: 0.1 })).toBe('Crit Chance at least 10%');
    expect(formatModifier({ stat: 'critChance', op: 'max', value: 0.75 })).toBe('Crit Chance at most 75%');
    expect(formatModifier({ stat: 'projectileCount', op: 'set', value: 3 })).toBe('Projectile Count = 3');
  });

  it('avoids float noise', () => {
    expect(formatModifier({ stat: 'gatherYield', op: 'add', value: 0.07 })).toBe('+7% Gather Yield');
  });

  it('produces a non-empty string containing a label for every StatKey and op', () => {
    const ops = ['add', 'mul', 'min', 'max', 'set'] as const;
    for (const stat of STAT_KEYS) {
      const meta = STAT_META[stat];
      expect(meta.label.length).toBeGreaterThan(0);
      for (const op of ops) {
        const text = formatModifier({ stat, op, value: 1.5 });
        expect(text.length).toBeGreaterThan(0);
        expect(text).toContain(meta.label);
      }
    }
  });

  it('declares a unit and neutral for every StatKey', () => {
    for (const stat of STAT_KEYS) {
      const meta = STAT_META[stat];
      expect(['flat', 'percent', 'multiplier']).toContain(meta.unit);
      expect(Number.isFinite(meta.neutral)).toBe(true);
    }
  });

  it('has no duplicate labels', () => {
    const labels = STAT_KEYS.map((k: StatKey) => STAT_META[k].label);
    expect(new Set(labels).size).toBe(labels.length);
  });
});

describe('explainStat', () => {
  it('attributes each contribution to its source', () => {
    const sources = [
      src('Skill: mining', { stat: 'oreYield', op: 'add', value: 0.1 }),
      src('pickaxe_bone', { stat: 'oreYield', op: 'add', value: 0.2 }, { stat: 'toolPower', op: 'add', value: 1 }),
      src('Prestige 1', { stat: 'oreYield', op: 'mul', value: 1.15 }),
    ];
    expect(explainStat(sources, 'oreYield', {}, yes)).toEqual([
      { label: 'Skill: mining', op: 'add', value: 0.1 },
      { label: 'pickaxe_bone', op: 'add', value: 0.2 },
      { label: 'Prestige 1', op: 'mul', value: 1.15 },
    ]);
  });

  it('omits entries excluded by when or scope', () => {
    const sources = [
      src('night only', { stat: 'oreYield', op: 'add', value: 1, when: [{ c: 'isNight' }] }),
      src('trees only', { stat: 'oreYield', op: 'add', value: 1, scope: { node: ['tree'] } }),
      src('always', { stat: 'oreYield', op: 'add', value: 1 }),
    ];
    expect(explainStat(sources, 'oreYield', {}, no).map((e) => e.label)).toEqual(['always']);
    expect(explainStat(sources, 'oreYield', { node: 'tree' }, yes).map((e) => e.label)).toEqual([
      'night only',
      'trees only',
      'always',
    ]);
  });

  it('returns an empty breakdown for an untouched stat', () => {
    expect(explainStat([src('a', { stat: 'oreYield', op: 'add', value: 1 })], 'maxHealth', {}, yes)).toEqual([]);
  });

  it('sums to the aggregated value for pure adds', () => {
    const sources = [src('a', { stat: 'toolPower', op: 'add', value: 2 }), src('b', { stat: 'toolPower', op: 'add', value: 3 })];
    const total = explainStat(sources, 'toolPower', {}, yes).reduce((acc, e) => acc + e.value, 0);
    expect(total).toBe(aggregate(sources, {}, {}, yes).toolPower);
  });
});
