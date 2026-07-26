/**
 * The pure half of automation.
 *
 * `AutomationSystem` owns the world; this file owns the arithmetic. Every one of
 * the seven `AutomationBehavior` kinds is resolved here into an
 * `AutomationEffect` — a description of what should happen — and the system is
 * the only thing that touches state to make it happen.
 *
 * The split is not decoration. Automation is the genre core, so its timing,
 * nuclear multiplier, aura multipliers and buffer arithmetic are the numbers
 * players will scrutinise hardest, and a pure function is the only way to test
 * them exhaustively without standing up a world, 35 structure defs and a
 * SpatialHash first. It also means the staggered scheduler and the behaviour
 * maths can be verified independently: the scheduler decides *when* a structure
 * is asked, this file decides *what* it produces when asked.
 *
 * The one thing this file must get right for the system's sake is catch-up.
 * Structures are ticked on a staggered wheel, so a behaviour is consulted once
 * every `staggerBuckets` seconds rather than every tick, and a period shorter
 * than that gap must still yield its full throughput. That is why `stepAutomation`
 * returns a `times` count instead of a boolean: throughput is a function of
 * elapsed ticks alone, never of how coarsely the scheduler happened to sample it.
 */

import type { AutomationBehavior } from '../../data/schema/world';
import type { DropEntry, LootTableDef } from '../../data/schema/items';
import type { Element } from '../../data/schema/effects';
import type { ItemId, NodeId } from '../../data/ids';
import { assertNever } from '../../core/types';

// ---------------------------------------------------------------------------
// Effects
// ---------------------------------------------------------------------------

/**
 * What one completion of a behaviour asks the world to do.
 *
 * Deliberately a value, not a callback: a description can be asserted on in a
 * unit test, logged in a desync diff, and — the reason it matters — resolved by
 * exactly one code path in the system rather than by seven.
 */
export type AutomationEffect =
  /** Not due yet, or a degenerate period. The system does nothing. */
  | { readonly kind: 'idle' }
  /** Strike one matching node in range, as if a player had hit it. */
  | { readonly kind: 'harvestNodes'; readonly nodes: readonly NodeId[]; readonly radius: number; readonly yieldMul: number }
  /** Roll a loot table straight into the buffer. Fish traps, offshore drills. */
  | { readonly kind: 'produce'; readonly table: string; readonly yieldMul: number }
  /** Plant a fresh harvestable node nearby, up to a local cap. The Quarry. */
  | { readonly kind: 'spawnNodes'; readonly nodes: readonly NodeId[]; readonly radius: number; readonly maxNodes: number }
  /** Hit the nearest hostile in range. Ballista, spike trap. */
  | { readonly kind: 'attack'; readonly damage: number; readonly radius: number; readonly element: Element }
  /** Vacuum loose drops in range into the buffer. The Droid. */
  | { readonly kind: 'collect'; readonly radius: number; readonly yieldMul: number }
  /** Credit coins to the structure's owner. Banks. */
  | { readonly kind: 'coins'; readonly amount: number }
  /** Mark crops in range watered so growth accelerates. Sprinkler. */
  | { readonly kind: 'water'; readonly radius: number };

export interface StepEnv {
  /** Progress carried in `StructureEntity.progress`, in ticks. */
  readonly progress: number;
  /** Ticks elapsed since this structure was last consulted. */
  readonly dTicks: number;
  /**
   * Production rate multiplier: `structureSpeed` (skills + Power Plant aura)
   * times the nuclear multiplier. Applied to *elapsed ticks* rather than to the
   * output quantity, so a faster structure genuinely runs more cycles and its
   * buffer fills sooner instead of a cycle magically yielding more.
   */
  readonly rate: number;
  /** `automationYield` (skills + Lighthouse aura). Scales quantities only. */
  readonly yieldMul: number;
}

export interface StepResult {
  /** Progress to write back. Always in `[0, periodTicks)` when `times > 0`. */
  readonly progress: number;
  /** How many completions are owed. 0 means `effect` is `idle`. */
  readonly times: number;
  readonly effect: AutomationEffect;
}

const IDLE: StepResult = { progress: 0, times: 0, effect: { kind: 'idle' } };

/** Period each behaviour kind declares. Extracted so the timing maths below is
 *  written once rather than inside all seven branches. */
function periodOf(b: AutomationBehavior): number {
  return b.periodTicks;
}

/**
 * Advance a behaviour's clock and describe what it produced.
 *
 * Pure: same inputs, same result, no world, no RNG, no clock. The RNG-dependent
 * part of automation (which loot entry dropped, which tile a node spawned on) is
 * deliberately *not* here — it belongs to the system, which owns the shared-world
 * generator, so that this function stays trivially reproducible.
 */
export function stepAutomation(b: AutomationBehavior, env: StepEnv): StepResult {
  const period = periodOf(b);
  const rate = Number.isFinite(env.rate) && env.rate > 0 ? env.rate : 0;
  // A non-positive or non-finite period would divide by zero and mint infinite
  // output. Treated as "disabled" rather than throwing, because a bad data entry
  // must not take the host's tick loop down with it.
  if (!(period > 0) || rate === 0 || !(env.dTicks > 0)) return IDLE;

  const advanced = env.progress + env.dTicks * rate;
  const times = Math.floor(advanced / period);
  if (times <= 0) return { progress: advanced, times: 0, effect: { kind: 'idle' } };
  const progress = advanced - times * period;

  const yieldMul = Number.isFinite(env.yieldMul) && env.yieldMul > 0 ? env.yieldMul : 1;

  switch (b.kind) {
    case 'harvestNodes':
      return { progress, times, effect: { kind: 'harvestNodes', nodes: b.nodes, radius: b.radius, yieldMul } };
    case 'generate':
      return { progress, times, effect: { kind: 'produce', table: b.table, yieldMul } };
    case 'spawnNodes':
      return { progress, times, effect: { kind: 'spawnNodes', nodes: b.nodes, radius: b.radius, maxNodes: b.maxNodes } };
    case 'attack':
      // Damage is NOT scaled by yield: `automationYield` is a drop-rate stat and
      // letting it inflate turret damage would make the Lighthouse a weapon buff
      // by accident.
      return { progress, times, effect: { kind: 'attack', damage: b.damage, radius: b.radius, element: b.element } };
    case 'collect':
      return { progress, times, effect: { kind: 'collect', radius: b.radius, yieldMul } };
    case 'coins':
      return { progress, times, effect: { kind: 'coins', amount: b.perPeriod * yieldMul } };
    case 'water':
      return { progress, times, effect: { kind: 'water', radius: b.radius } };
    default:
      return assertNever(b, 'AutomationBehavior');
  }
}

// ---------------------------------------------------------------------------
// Loot tables for `generate`
// ---------------------------------------------------------------------------

/**
 * The two tables `structures.ts` names.
 *
 * STOPGAP, and flagged as one: `LootTableDef` exists in the item schema but no
 * `src/data/loot.ts` was ever authored, so `loot_fish_trap` and
 * `loot_offshore_drill` are dangling references. Inventing a data file is not
 * this agent's to do, and hard-coding two tables inside the *system* would hide
 * content in code. Keeping them here, in the pure module, next to a comment that
 * says what they are, means the eventual `LOOT_TABLES` table is a one-line
 * redirect of `lootTable()` and nothing else changes.
 *
 * Contents mirror `nodes.ts`: the fish trap draws the ordinary fishing spread
 * minus the archaeology rarities (a trap should not out-perform a rod at the
 * thing the rod exists for), and the drill draws seabed minerals.
 */
const LOOT_TABLES: Readonly<Record<string, LootTableDef>> = {
  loot_fish_trap: {
    id: 'loot_fish_trap',
    rolls: 1,
    entries: [
      { item: 'fish', min: 1, max: 2, chance: 0.75 },
      { item: 'squid', min: 1, max: 1, chance: 0.2 },
      { item: 'jellyfish', min: 1, max: 1, chance: 0.1 },
    ],
  },
  loot_offshore_drill: {
    id: 'loot_offshore_drill',
    rolls: 2,
    entries: [
      { item: 'sand', min: 1, max: 3, chance: 0.7 },
      { item: 'clay', min: 1, max: 2, chance: 0.45 },
      { item: 'coal', min: 1, max: 2, chance: 0.3 },
      { item: 'iron_ore', min: 1, max: 1, chance: 0.15 },
      { item: 'uranium', min: 1, max: 1, chance: 0.02 },
    ],
  },
};

export function lootTable(id: string): LootTableDef | undefined {
  return LOOT_TABLES[id];
}

/** Table ids this module can resolve. Asserted against `structures.ts` by a test
 *  so a renamed table is a failing test rather than a silently barren trap. */
export const LOOT_TABLE_IDS: readonly string[] = Object.keys(LOOT_TABLES);

export interface RolledStack {
  readonly item: ItemId;
  readonly n: number;
}

/**
 * Roll a loot table.
 *
 * `rand` is injected rather than imported so this stays pure and a test can feed
 * it a scripted sequence; the system passes `ctx.rng()`'s float, which is the
 * shared-world stream every peer replays identically.
 *
 * `chanceMul` is where `automationYield` lands for generators: it raises the
 * probability of each entry rather than the stack size, so a Lighthouse makes a
 * fish trap catch *more often* instead of catching impossible 3-fish singles.
 * Quantities still scale by the same factor, floored at the table's own minimum
 * so a roll never yields zero of something it said it found.
 */
export function rollLoot(
  table: LootTableDef,
  rand: () => number,
  chanceMul = 1,
  entryFilter: (e: DropEntry) => boolean = () => true,
): RolledStack[] {
  const out: RolledStack[] = [];
  const rolls = Math.max(1, Math.floor(table.rolls));
  const eligible = table.entries.filter(entryFilter);

  // `oneOf` entries are mutually exclusive — a rock yields at most one gem — so
  // they are resolved as a single weighted pick per group rather than as
  // independent rolls. Rolling them independently would let a rock drop two gems,
  // which is exactly the bug the field exists to prevent. Group order comes from
  // the table, never from object iteration.
  const groupOrder: string[] = [];
  const groups = new Map<string, DropEntry[]>();
  const solo: DropEntry[] = [];
  for (const e of eligible) {
    if (e.oneOf === undefined) {
      solo.push(e);
      continue;
    }
    const bucket = groups.get(e.oneOf);
    if (bucket === undefined) {
      groups.set(e.oneOf, [e]);
      groupOrder.push(e.oneOf);
    } else {
      bucket.push(e);
    }
  }

  const quantity = (entry: DropEntry): number => {
    const span = Math.max(0, entry.max - entry.min);
    const base = entry.min + Math.floor(rand() * (span + 1));
    return Math.max(entry.min, Math.round(base * chanceMul));
  };

  for (let r = 0; r < rolls; r++) {
    for (const entry of solo) {
      if (rand() >= Math.min(1, entry.chance * chanceMul)) continue;
      out.push({ item: entry.item, n: quantity(entry) });
    }
    for (const key of groupOrder) {
      const bucket = groups.get(key) ?? [];
      let total = 0;
      for (const e of bucket) total += Math.max(0, e.chance * chanceMul);
      if (total <= 0) continue;
      const roll = rand();
      if (roll >= Math.min(1, total)) continue;
      // When the group's chances already sum below 1 the roll is directly
      // comparable; once `chanceMul` pushes the total past 1 the group always
      // fires, so the roll is re-scaled to keep the pick weighted by relative
      // chance rather than starving the tail entries.
      let acc = 0;
      const target = total > 1 ? roll * total : roll;
      for (const e of bucket) {
        acc += Math.max(0, e.chance * chanceMul);
        if (target < acc) {
          out.push({ item: e.item, n: quantity(e) });
          break;
        }
      }
    }
  }
  return out;
}

/**
 * Fold a rolled list into a buffer, respecting the cap.
 *
 * A full buffer STALLS: the surplus is reported back rather than dropped, so a
 * player who leaves a fish trap running for an hour finds it full, not empty.
 * Silent deletion of overflow is the exact failure the `bufferCap` field exists
 * to make visible.
 */
export interface BufferFill {
  readonly accepted: RolledStack[];
  readonly stalled: RolledStack[];
}

export function fillBuffer(
  buffer: Partial<Record<ItemId, number>>,
  stacks: readonly RolledStack[],
  cap: number | undefined,
): BufferFill {
  const accepted: RolledStack[] = [];
  const stalled: RolledStack[] = [];
  if (cap === undefined) return { accepted: [...stacks], stalled };

  let held = 0;
  for (const n of Object.values(buffer)) held += n ?? 0;

  for (const st of stacks) {
    const room = Math.max(0, cap - held);
    if (room <= 0) {
      stalled.push(st);
      continue;
    }
    const take = Math.min(room, st.n);
    if (take > 0) accepted.push({ item: st.item, n: take });
    if (take < st.n) stalled.push({ item: st.item, n: st.n - take });
    held += take;
  }
  return { accepted, stalled };
}
