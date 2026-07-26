/**
 * Feats — the answer to "what is there to do at the end?".
 *
 * That question is the headline complaint about the game this one succeeds, so
 * the rule here is absolute and asserted by a test: EVERY feat pays out
 * something usable. A feat that grants a badge and nothing else is a failed
 * feat, and there are none in this table.
 *
 * Triggers reuse three existing mechanisms rather than inventing tracking code:
 * a `StatCounterId` threshold, an event count, or a `Condition` list re-checked
 * when a named event fires. Every counter in `STAT_COUNTER_IDS` is therefore a
 * free content hook.
 */

import type { FeatId } from './ids';
import { FEAT_IDS } from './ids';
import type { Reward } from './schema/effects';
import type { FeatDef, FeatTrigger } from './schema/progression';
import { t } from '../core/types';

interface Spec {
  readonly trigger: FeatTrigger;
  readonly rewards: readonly Reward[];
  readonly hidden?: boolean;
}

const stat = (key: Extract<FeatTrigger, { kind: 'stat' }>['key'], n: number): FeatTrigger => ({ kind: 'stat', key, n });

const SPECS: Record<FeatId, Spec> = {
  /** The tutorial feat. Pays a starter purse rather than a congratulation. */
  feat_first_blood: {
    trigger: { kind: 'event', event: 'EnemyKilled', times: 1 },
    rewards: [
      { r: 'coins', n: 250 },
      { r: 'xp', n: 100 },
    ],
  },

  feat_landowner: {
    trigger: stat('landsBought', 10),
    rewards: [
      { r: 'coins', n: 5_000 },
      { r: 'skillPoint', n: 1 },
    ],
  },

  /** All 49 parcels. The reward is the two things a completionist still wants:
   *  another point to spend and a permanent health bump. */
  feat_continental: {
    trigger: stat('landsBought', 48),
    rewards: [
      { r: 'coins', n: 25_000 },
      { r: 'skillPoint', n: 1 },
      { r: 'maxHealth', n: 25 },
    ],
  },

  feat_bank_empire: {
    trigger: {
      kind: 'condition',
      all: [{ c: 'hasStructure', structure: 'bank', n: 10 }],
      on: ['StructureBuilt'],
    },
    rewards: [
      { r: 'coins', n: 20_000 },
      { r: 'item', item: 'gold_key', n: 2 },
      // A permanent interest bump: the buff path with a very long duration is
      // how "passive forever" is expressed without a second mechanism.
      { r: 'buff', mods: [{ stat: 'bankInterest', op: 'add', value: 0.01 }], ticks: 2_160_000, tag: 'prestige' },
    ],
  },

  feat_nuclear_master: {
    trigger: {
      kind: 'condition',
      all: [{ c: 'hasItem', item: 'nuclear_fuel_cell', n: 10 }],
      on: ['ItemGained'],
    },
    rewards: [
      { r: 'item', item: 'nuclear_machinery', n: 5 },
      { r: 'coins', n: 15_000 },
      { r: 'xp', n: 5_000 },
    ],
  },

  feat_void_master: {
    trigger: stat('voidRoundsCleared', 30),
    rewards: [
      { r: 'item', item: 'void_shard', n: 50 },
      { r: 'maxHealth', n: 25 },
      { r: 'skillPoint', n: 1 },
    ],
  },

  /** The museum's own reward. The seal is wearable gear, not a trophy. */
  feat_museum_complete: {
    trigger: stat('itemsDonated', 40),
    rewards: [
      { r: 'item', item: 'seal_museum', n: 1 },
      { r: 'coins', n: 50_000 },
    ],
  },

  feat_puzzle_solver: {
    trigger: stat('puzzlesSolved', 19),
    rewards: [
      { r: 'item', item: 'legendary_gem', n: 1 },
      { r: 'skillPoint', n: 1 },
      { r: 'coins', n: 10_000 },
    ],
  },

  feat_dungeon_delver: {
    trigger: stat('dungeonsCleared', 5),
    rewards: [
      { r: 'item', item: 'holy_relic', n: 1 },
      { r: 'coins', n: 15_000 },
      { r: 'maxHealth', n: 15 },
    ],
  },

  feat_master_craftsman: {
    trigger: stat('itemsCrafted', 1_000),
    rewards: [
      { r: 'coins', n: 10_000 },
      { r: 'xp', n: 8_000 },
      { r: 'buff', mods: [{ stat: 'craftSpeed', op: 'add', value: 0.1 }], ticks: 2_160_000, tag: 'prestige' },
    ],
  },

  /** Hidden: finding out the tree pays out again is a better moment than
   *  reading about it in a list at hour one. */
  feat_full_tree: {
    trigger: stat('skillsUnlocked', 64),
    hidden: true,
    rewards: [
      { r: 'item', item: 'heart_container', n: 2 },
      { r: 'maxHealth', n: 50 },
      { r: 'coins', n: 40_000 },
    ],
  },

  feat_prestige: {
    trigger: stat('prestigeCount', 1),
    hidden: true,
    rewards: [
      { r: 'coins', n: 100_000 },
      { r: 'maxHealth', n: 25 },
      { r: 'item', item: 'golden_egg', n: 1 },
    ],
  },
};

function build(): Record<FeatId, FeatDef> {
  const out = {} as Record<FeatId, FeatDef>;
  for (const id of FEAT_IDS) {
    const s = SPECS[id];
    out[id] = {
      id,
      icon: `icon_${id}`,
      hidden: s.hidden,
      trigger: s.trigger,
      rewards: s.rewards,
      name: t(`feat.${id}.name`),
      desc: t(`feat.${id}.desc`),
    };
  }
  return out;
}

/** Total over `FeatId`. */
export const FEATS: Record<FeatId, FeatDef> = build();

export function featDef(id: FeatId): FeatDef {
  return FEATS[id];
}
