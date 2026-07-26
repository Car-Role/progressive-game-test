import { describe, expect, it } from 'vitest';
import { describeCondition, evalAll, evalCondition, isDay, isNight } from './conditions';
import type { Condition } from '../../data/schema/effects';
import { createGameState } from '../../state/createState';
import type { GameState } from '../../state/GameState';
import { asEntityId, asLandIndex, asPlayerId, asTick } from '../../core/types';
import { BALANCE } from '../../data/balance';
import { STARTING_LAND } from '../../data/ids';
import type { PlayerState } from '../../state/PlayerState';

const P1 = asPlayerId('p1');

function fresh(): { s: GameState; p: PlayerState } {
  const s = createGameState(123);
  const p = s.players[P1];
  if (p === undefined) throw new Error('fixture player missing');
  return { s, p };
}

const check = (s: GameState, c: Condition): boolean => evalCondition(s, P1, c);

describe('isNight / isDay', () => {
  const boundary = 1 - BALANCE.world.nightFraction;

  it('is day just before the boundary', () => {
    expect(isNight({ timeOfDay: boundary - 0.001 })).toBe(false);
    expect(isDay({ timeOfDay: boundary - 0.001 })).toBe(true);
  });

  it('is night exactly at the boundary', () => {
    expect(isNight({ timeOfDay: boundary })).toBe(true);
  });

  it('is night just after the boundary', () => {
    expect(isNight({ timeOfDay: boundary + 0.001 })).toBe(true);
  });

  it('is day at dawn', () => {
    expect(isNight({ timeOfDay: 0 })).toBe(false);
  });

  it('wraps a value outside 0..1 onto the same wheel', () => {
    expect(isNight({ timeOfDay: 1.9 })).toBe(true);
    expect(isNight({ timeOfDay: -0.01 })).toBe(true);
    expect(isNight({ timeOfDay: 2.1 })).toBe(false);
  });

  it('agrees with the isNight/isDay conditions', () => {
    const { s } = fresh();
    s.world.timeOfDay = boundary;
    expect(check(s, { c: 'isNight' })).toBe(true);
    expect(check(s, { c: 'isDay' })).toBe(false);
    s.world.timeOfDay = 0.1;
    expect(check(s, { c: 'isNight' })).toBe(false);
    expect(check(s, { c: 'isDay' })).toBe(true);
  });
});

describe('every condition variant', () => {
  it('hasSkill', () => {
    const { s, p } = fresh();
    expect(check(s, { c: 'hasSkill', skill: 'mining' })).toBe(false);
    p.skills.push('mining');
    expect(check(s, { c: 'hasSkill', skill: 'mining' })).toBe(true);
    expect(check(s, { c: 'hasSkill', skill: 'fishing' })).toBe(false);
  });

  it('hasItem with an implicit count of 1', () => {
    const { s, p } = fresh();
    expect(check(s, { c: 'hasItem', item: 'wood' })).toBe(false);
    p.inventory[0] = { item: 'wood', n: 1 };
    expect(check(s, { c: 'hasItem', item: 'wood' })).toBe(true);
  });

  it('hasItem with an explicit count, summed across slots', () => {
    const { s, p } = fresh();
    p.inventory[0] = { item: 'wood', n: 3 };
    p.inventory[5] = { item: 'wood', n: 4 };
    expect(check(s, { c: 'hasItem', item: 'wood', n: 7 })).toBe(true);
    expect(check(s, { c: 'hasItem', item: 'wood', n: 8 })).toBe(false);
  });

  it('hasStructure', () => {
    const { s } = fresh();
    expect(check(s, { c: 'hasStructure', structure: 'furnace' })).toBe(false);
    const id = asEntityId('p1:1');
    s.world.structures[id] = {
      id,
      def: 'furnace',
      tx: 0,
      ty: 0,
      land: asLandIndex(STARTING_LAND),
      builtBy: s.runtime.localNum,
      progress: 0,
      buffer: {},
      job: null,
      nuclear: false,
      auraDirty: false,
    };
    expect(check(s, { c: 'hasStructure', structure: 'furnace' })).toBe(true);
    expect(check(s, { c: 'hasStructure', structure: 'furnace', n: 2 })).toBe(false);
    expect(check(s, { c: 'hasStructure', structure: 'bank' })).toBe(false);
  });

  it('level', () => {
    const { s, p } = fresh();
    expect(check(s, { c: 'level', min: 5 })).toBe(false);
    p.level = 5;
    expect(check(s, { c: 'level', min: 5 })).toBe(true);
  });

  it('inBiome', () => {
    const { s, p } = fresh();
    expect(check(s, { c: 'inBiome', biome: 'grass' })).toBe(true);
    expect(check(s, { c: 'inBiome', biome: 'fire' })).toBe(false);
    p.land = asLandIndex(9999);
    expect(check(s, { c: 'inBiome', biome: 'grass' })).toBe(false);
  });

  it('ownsLand', () => {
    const { s } = fresh();
    expect(check(s, { c: 'ownsLand', land: STARTING_LAND })).toBe(true);
    expect(check(s, { c: 'ownsLand', land: 0 })).toBe(false);
    expect(check(s, { c: 'ownsLand', land: 12345 })).toBe(false);
  });

  it('landsOwned', () => {
    const { s } = fresh();
    expect(check(s, { c: 'landsOwned', min: 1 })).toBe(true);
    expect(check(s, { c: 'landsOwned', min: 2 })).toBe(false);
    const land = s.world.lands[0];
    if (land !== undefined) land.owned = true;
    expect(check(s, { c: 'landsOwned', min: 2 })).toBe(true);
  });

  it('weather', () => {
    const { s } = fresh();
    expect(check(s, { c: 'weather', weather: 'clear' })).toBe(true);
    s.world.weather = 'storm';
    expect(check(s, { c: 'weather', weather: 'clear' })).toBe(false);
    expect(check(s, { c: 'weather', weather: 'storm' })).toBe(true);
  });

  it('healthBelow', () => {
    const { s, p } = fresh();
    expect(check(s, { c: 'healthBelow', frac: 0.5 })).toBe(false);
    p.health = p.maxHealthBase * 0.25;
    expect(check(s, { c: 'healthBelow', frac: 0.5 })).toBe(true);
  });

  it('healthBelow is false with a non-positive max', () => {
    const { s, p } = fresh();
    p.maxHealthBase = 0;
    expect(check(s, { c: 'healthBelow', frac: 0.5 })).toBe(false);
  });

  it('energyAbove', () => {
    const { s, p } = fresh();
    expect(check(s, { c: 'energyAbove', frac: 0.5 })).toBe(true);
    p.energy = p.maxEnergyBase * 0.25;
    expect(check(s, { c: 'energyAbove', frac: 0.5 })).toBe(false);
  });

  it('energyAbove is false with a non-positive max', () => {
    const { s, p } = fresh();
    p.maxEnergyBase = 0;
    expect(check(s, { c: 'energyAbove', frac: 0 })).toBe(false);
  });

  it('stat', () => {
    const { s, p } = fresh();
    expect(check(s, { c: 'stat', key: 'rocksMined', min: 10 })).toBe(false);
    p.stats.rocksMined = 10;
    expect(check(s, { c: 'stat', key: 'rocksMined', min: 10 })).toBe(true);
  });

  it('puzzleSolved', () => {
    const { s } = fresh();
    expect(check(s, { c: 'puzzleSolved', puzzle: 'lights_out' })).toBe(false);
    s.world.puzzles.lights_out.solved = true;
    expect(check(s, { c: 'puzzleSolved', puzzle: 'lights_out' })).toBe(true);
  });

  it('puzzleSolved is false for an unknown puzzle id', () => {
    const { s } = fresh();
    expect(check(s, { c: 'puzzleSolved', puzzle: 'no_such_puzzle' })).toBe(false);
  });

  it('dungeonCleared', () => {
    const { s } = fresh();
    expect(check(s, { c: 'dungeonCleared', dungeon: 'crystal_cave' })).toBe(false);
    s.world.dungeons.crystal_cave.cleared = true;
    expect(check(s, { c: 'dungeonCleared', dungeon: 'crystal_cave' })).toBe(true);
    expect(check(s, { c: 'dungeonCleared', dungeon: 'nowhere' })).toBe(false);
  });

  it('questDone', () => {
    const { s, p } = fresh();
    expect(check(s, { c: 'questDone', quest: 'druids_fiber' })).toBe(false);
    p.quests.druids_fiber = { state: 'active', counters: [0], node: null };
    expect(check(s, { c: 'questDone', quest: 'druids_fiber' })).toBe(false);
    p.quests.druids_fiber = { state: 'complete', counters: [1], node: null };
    expect(check(s, { c: 'questDone', quest: 'druids_fiber' })).toBe(true);
  });

  it('prestigeAtLeast', () => {
    const { s, p } = fresh();
    expect(check(s, { c: 'prestigeAtLeast', n: 1 })).toBe(false);
    p.prestige = 3;
    expect(check(s, { c: 'prestigeAtLeast', n: 1 })).toBe(true);
    expect(check(s, { c: 'prestigeAtLeast', n: 4 })).toBe(false);
  });
});

describe('composites', () => {
  it('not inverts', () => {
    const { s } = fresh();
    expect(check(s, { c: 'not', of: { c: 'level', min: 1 } })).toBe(false);
    expect(check(s, { c: 'not', of: { c: 'level', min: 99 } })).toBe(true);
  });

  it('anyOf is a disjunction', () => {
    const { s } = fresh();
    expect(check(s, { c: 'anyOf', of: [{ c: 'level', min: 99 }, { c: 'level', min: 1 }] })).toBe(true);
    expect(check(s, { c: 'anyOf', of: [{ c: 'level', min: 99 }, { c: 'prestigeAtLeast', n: 1 }] })).toBe(false);
  });

  it('an empty anyOf is false', () => {
    const { s } = fresh();
    expect(check(s, { c: 'anyOf', of: [] })).toBe(false);
  });

  it('nests composites', () => {
    const { s, p } = fresh();
    p.skills.push('mining');
    const c: Condition = {
      c: 'anyOf',
      of: [
        { c: 'not', of: { c: 'hasSkill', skill: 'mining' } },
        { c: 'anyOf', of: [{ c: 'level', min: 99 }, { c: 'isDay' }] },
      ],
    };
    expect(check(s, c)).toBe(true);
    s.world.timeOfDay = 0.95;
    expect(check(s, c)).toBe(false);
  });

  it('double negation is identity', () => {
    const { s } = fresh();
    expect(check(s, { c: 'not', of: { c: 'not', of: { c: 'level', min: 1 } } })).toBe(true);
  });
});

describe('missing player', () => {
  const ghost = asPlayerId('ghost');

  it('returns false rather than throwing', () => {
    const { s } = fresh();
    expect(evalCondition(s, ghost, { c: 'level', min: 1 })).toBe(false);
    expect(evalCondition(s, ghost, { c: 'isDay' })).toBe(false);
  });

  it('does not negate an unknown player into a true', () => {
    const { s } = fresh();
    expect(evalCondition(s, ghost, { c: 'not', of: { c: 'level', min: 999 } })).toBe(false);
  });

  it('makes evalAll false too', () => {
    const { s } = fresh();
    expect(evalAll(s, ghost, [{ c: 'isDay' }])).toBe(false);
  });
});

describe('evalAll', () => {
  it('undefined means ungated', () => {
    const { s } = fresh();
    expect(evalAll(s, P1, undefined)).toBe(true);
  });

  it('an empty list is vacuously true', () => {
    const { s } = fresh();
    expect(evalAll(s, P1, [])).toBe(true);
  });

  it('requires every condition', () => {
    const { s, p } = fresh();
    p.level = 5;
    expect(evalAll(s, P1, [{ c: 'level', min: 5 }, { c: 'isDay' }])).toBe(true);
    expect(evalAll(s, P1, [{ c: 'level', min: 6 }, { c: 'isDay' }])).toBe(false);
  });

  it('short-circuits on the first failure', () => {
    const { s } = fresh();
    // lastSeenAt is irrelevant here; the assertion is simply that a later
    // impossible condition cannot rescue an earlier failure.
    s.players[P1]?.lastSeenAt satisfies unknown;
    expect(evalAll(s, P1, [{ c: 'level', min: 99 }, { c: 'level', min: 1 }])).toBe(false);
  });
});

describe('describeCondition', () => {
  const all: Condition[] = [
    { c: 'hasSkill', skill: 'mining' },
    { c: 'hasItem', item: 'wood' },
    { c: 'hasItem', item: 'wood', n: 5 },
    { c: 'hasStructure', structure: 'furnace' },
    { c: 'level', min: 10 },
    { c: 'inBiome', biome: 'winter' },
    { c: 'ownsLand', land: 3 },
    { c: 'landsOwned', min: 4 },
    { c: 'isNight' },
    { c: 'isDay' },
    { c: 'weather', weather: 'storm' },
    { c: 'healthBelow', frac: 0.25 },
    { c: 'energyAbove', frac: 0.5 },
    { c: 'stat', key: 'rocksMined', min: 100 },
    { c: 'puzzleSolved', puzzle: 'lights_out' },
    { c: 'dungeonCleared', dungeon: 'skull_maze' },
    { c: 'questDone', quest: 'druids_fiber' },
    { c: 'prestigeAtLeast', n: 2 },
    { c: 'not', of: { c: 'isNight' } },
    { c: 'anyOf', of: [{ c: 'isNight' }, { c: 'level', min: 3 }] },
    { c: 'anyOf', of: [] },
  ];

  it('is non-empty for every variant', () => {
    for (const c of all) expect(describeCondition(c).length).toBeGreaterThan(0);
  });

  it('covers every discriminant in the union', () => {
    expect(new Set(all.map((c) => c.c)).size).toBe(19);
  });

  it('titleizes ids for display', () => {
    expect(describeCondition({ c: 'hasSkill', skill: 'novice_potions' })).toBe('Requires: Novice Potions');
  });

  it('renders fractions as percentages', () => {
    expect(describeCondition({ c: 'healthBelow', frac: 0.25 })).toContain('25%');
  });

  it('nests composite descriptions', () => {
    const text = describeCondition({ c: 'not', of: { c: 'anyOf', of: [{ c: 'isNight' }, { c: 'isDay' }] } });
    expect(text).toContain('At night');
    expect(text).toContain('During the day');
  });

  it('describes an empty anyOf as never', () => {
    expect(describeCondition({ c: 'anyOf', of: [] })).toBe('Never');
  });
});

describe('tick independence', () => {
  it('does not read the clock', () => {
    const { s } = fresh();
    const before = check(s, { c: 'isDay' });
    s.world.tick = asTick(999_999);
    expect(check(s, { c: 'isDay' })).toBe(before);
  });
});
