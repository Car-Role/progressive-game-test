/**
 * The one condition evaluator.
 *
 * Conditions gate modifiers, quest availability, puzzle stages, feat triggers
 * and recipe visibility. Because there is exactly one union and exactly one
 * evaluator, a new gating rule becomes available to all five subsystems at once
 * — and, just as importantly, all five agree about whether it holds. Five
 * near-identical evaluators would drift, and a modifier that thinks it is night
 * while the spawn table thinks it is day is a bug nobody can reproduce.
 *
 * Nothing here throws. An absent player, an unknown puzzle id or an out-of-range
 * land yields `false`. These evaluations run inside the tick loop and inside
 * host validation of client commands, where a thrown error would abort the
 * remaining systems for the frame.
 */

import { BALANCE } from '../../data/balance';
import type { Condition } from '../../data/schema/effects';
import type { PlayerId } from '../../core/types';
import { assertNever } from '../../core/types';
import type { GameState } from '../../state/GameState';
import type { DungeonState, PuzzleProgress, WorldState } from '../../state/WorldState';
import type { PlayerState, QuestProgress } from '../../state/PlayerState';

/**
 * The day/night boundary. THE definitive answer, deliberately in one place.
 *
 * Lighting, NPC schedules, spawn tables, weather and at least three puzzles all
 * need to agree on whether it is night; the Moon Sword Obelisk accepting a
 * strike while the sky is still lit is exactly the class of inconsistency that
 * a second copy of this expression would produce.
 *
 * `timeOfDay` is 0..1 with 0 = dawn, so night is the final `nightFraction` of
 * the day and the boundary is inclusive at its start. A value that has drifted
 * outside 0..1 (or arrived negative from a malformed peer snapshot) is folded
 * back onto the wheel rather than producing an arbitrary answer — but only when
 * it is actually out of range, because the fold is not bit-exact and would
 * otherwise move a value sitting precisely on the boundary.
 */
export function isNight(world: Pick<WorldState, 'timeOfDay'>): boolean {
  const raw = world.timeOfDay;
  const t = raw >= 0 && raw < 1 ? raw : ((raw % 1) + 1) % 1;
  return t >= 1 - BALANCE.world.nightFraction;
}

export function isDay(world: Pick<WorldState, 'timeOfDay'>): boolean {
  return !isNight(world);
}

function countItem(player: PlayerState, item: string): number {
  let total = 0;
  for (const slot of player.inventory) {
    if (slot !== null && slot.item === item) total += slot.n;
  }
  return total;
}

function countStructures(state: GameState, structure: string): number {
  let total = 0;
  for (const s of Object.values(state.world.structures)) {
    if (s.def === structure) total += 1;
  }
  return total;
}

function countOwnedLands(state: GameState): number {
  let total = 0;
  for (const land of state.world.lands) {
    if (land.owned) total += 1;
  }
  return total;
}

/**
 * `puzzleSolved` / `dungeonCleared` / `questDone` carry plain `string` ids in the
 * schema (they predate the id unions being importable from there), so the record
 * lookups are widened rather than indexed by their key union. Widening the read
 * is safe; it can only ever produce `undefined`, which every caller treats as
 * "not done".
 */
function puzzleOf(state: GameState, id: string): PuzzleProgress | undefined {
  return (state.world.puzzles as Record<string, PuzzleProgress | undefined>)[id];
}

function dungeonOf(state: GameState, id: string): DungeonState | undefined {
  return (state.world.dungeons as Record<string, DungeonState | undefined>)[id];
}

/**
 * Evaluate one condition.
 *
 * The switch is exhaustive and ends in `assertNever`, so a future `Condition`
 * variant is a compile error here rather than a silent `false` that quietly
 * disables whatever content used it.
 */
export function evalCondition(state: GameState, playerId: PlayerId, c: Condition): boolean {
  const p = state.players[playerId];
  // A missing player makes every claim about them false — including a `not`,
  // since "unknown" is not the same as "false" and must not be negated into a
  // true. Bailing here rather than per-variant keeps that uniform.
  if (p === undefined) return false;

  switch (c.c) {
    case 'hasSkill':
      return p.skills.includes(c.skill);
    case 'hasItem':
      return countItem(p, c.item) >= (c.n ?? 1);
    case 'hasStructure':
      return countStructures(state, c.structure) >= (c.n ?? 1);
    case 'level':
      return p.level >= c.min;
    case 'inBiome': {
      const land = state.world.lands[p.land];
      return land !== undefined && land.biome === c.biome;
    }
    case 'ownsLand': {
      const land = state.world.lands[c.land];
      return land !== undefined && land.owned;
    }
    case 'landsOwned':
      return countOwnedLands(state) >= c.min;
    case 'isNight':
      return isNight(state.world);
    case 'isDay':
      return isDay(state.world);
    case 'weather':
      return state.world.weather === c.weather;
    case 'healthBelow': {
      // Against the BASE max, not the aggregated one: effective max health is
      // produced by `aggregate`, which evaluates conditions, so reading it here
      // would be a cycle.
      if (p.maxHealthBase <= 0) return false;
      return p.health / p.maxHealthBase < c.frac;
    }
    case 'energyAbove': {
      if (p.maxEnergyBase <= 0) return false;
      return p.energy / p.maxEnergyBase > c.frac;
    }
    case 'stat':
      return p.stats[c.key] >= c.min;
    case 'puzzleSolved':
      return puzzleOf(state, c.puzzle)?.solved === true;
    case 'dungeonCleared':
      return dungeonOf(state, c.dungeon)?.cleared === true;
    case 'questDone': {
      const q = (p.quests as Record<string, QuestProgress | undefined>)[c.quest];
      return q?.state === 'complete';
    }
    case 'prestigeAtLeast':
      return p.prestige >= c.n;
    case 'not':
      return !evalCondition(state, playerId, c.of);
    case 'anyOf': {
      for (const inner of c.of) {
        if (evalCondition(state, playerId, inner)) return true;
      }
      // An empty `anyOf` is false: a disjunction over nothing is unsatisfied.
      return false;
    }
    default:
      return assertNever(c, 'Condition');
  }
}

/**
 * Conjunction over a list. `undefined` means "ungated" and is true — which is
 * what lets every schema field spell "no requirements" as an omitted array.
 */
export function evalAll(state: GameState, playerId: PlayerId, cs: readonly Condition[] | undefined): boolean {
  if (cs === undefined) return true;
  for (const c of cs) {
    if (!evalCondition(state, playerId, c)) return false;
  }
  return true;
}

/** `snake_case_id` -> `Snake Case Id`, so ids are presentable without an i18n round-trip. */
function titleize(id: string): string {
  return id
    .split('_')
    .filter((w) => w.length > 0)
    .map((w) => (w[0] ?? '').toUpperCase() + w.slice(1))
    .join(' ');
}

const pct = (frac: number): string => `${Number((frac * 100).toFixed(2))}%`;

/**
 * Tooltip prose for a condition.
 *
 * Paired with `formatModifier`, this is what makes a gated bonus explain itself:
 * content authors write data and the UI reads "+15% Ore Yield — Requires:
 * Mining" with no per-item copy.
 */
export function describeCondition(c: Condition): string {
  switch (c.c) {
    case 'hasSkill':
      return `Requires: ${titleize(c.skill)}`;
    case 'hasItem':
      return `Requires ${c.n ?? 1}× ${titleize(c.item)}`;
    case 'hasStructure':
      return `Requires ${c.n ?? 1}× ${titleize(c.structure)}`;
    case 'level':
      return `Requires level ${c.min}`;
    case 'inBiome':
      return `In the ${titleize(c.biome)} biome`;
    case 'ownsLand':
      return `Requires land ${c.land}`;
    case 'landsOwned':
      return `Requires ${c.min} lands owned`;
    case 'isNight':
      return 'At night';
    case 'isDay':
      return 'During the day';
    case 'weather':
      return `During ${titleize(c.weather)}`;
    case 'healthBelow':
      return `While below ${pct(c.frac)} health`;
    case 'energyAbove':
      return `While above ${pct(c.frac)} energy`;
    case 'stat':
      return `Requires ${titleize(c.key)} ${c.min}`;
    case 'puzzleSolved':
      return `Requires puzzle solved: ${titleize(c.puzzle)}`;
    case 'dungeonCleared':
      return `Requires dungeon cleared: ${titleize(c.dungeon)}`;
    case 'questDone':
      return `Requires quest complete: ${titleize(c.quest)}`;
    case 'prestigeAtLeast':
      return `Requires prestige ${c.n}`;
    case 'not':
      return `Not: ${describeCondition(c.of)}`;
    case 'anyOf':
      return c.of.length === 0 ? 'Never' : `Any of: ${c.of.map(describeCondition).join(', ')}`;
    default:
      return assertNever(c, 'Condition');
  }
}
