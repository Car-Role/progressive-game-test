/**
 * The one function that resolves every bonus in the game.
 *
 * Skills, tool perks, gear stats, potion buffs, shrine blessings, prestige
 * multipliers and AoE structure auras are ALL `Modifier[]`, and they all flow
 * through `aggregate()`. Nothing else in the codebase is permitted to invent a
 * second way of combining bonuses, because a second way is a second answer, and
 * two answers is a desync.
 *
 * COMPOSITION ORDER — fixed, total, and load-bearing:
 *
 *   1. base value (caller-supplied, else the stat's declared neutral)
 *   2. every `add`, summed
 *   3. every `mul`, multiplied
 *   4. `max` (upper bound) then `min` (lower bound)
 *   5. `set`, which wins outright
 *
 * Determinism here is not cosmetic. Two peers must compute identical effective
 * stats from the same modifier set or they disagree about damage, yield and
 * cost, and the simulation diverges. `add` and `mul` are each commutative
 * within their own phase, so the *set* of modifiers determines the result
 * regardless of source ordering — which is what makes `collectSources` order a
 * presentation concern rather than a correctness one. Mixing the phases would
 * destroy that property: `(base + a) * m` and `(base * m) + a` differ, so the
 * phase boundary is the guarantee.
 *
 * The clamp phase sits after `mul` so that a declared bound means "the final
 * number", not "the number before multipliers" — a cap that multipliers can
 * exceed is not a cap. `min` is applied after `max` so a contradictory pair
 * resolves in favour of the guaranteed floor.
 */

import { BALANCE } from '../../data/balance';
import { GEAR_SLOTS, SKILL_IDS, TOOL_CHAINS } from '../../data/ids';
import type { ItemId, SkillId, ToolChainName } from '../../data/ids';
import type {
  Condition,
  EvalContext,
  Modifier,
  ModifierOp,
  ModifierScope,
  StatBlock,
  StatKey,
} from '../../data/schema/effects';
import type { PlayerId } from '../../core/types';
import { assertNever } from '../../core/types';
import type { GameState } from '../../state/GameState';
import { evalCondition } from './conditions';

// ---------------------------------------------------------------------------
// Stat presentation & aggregation metadata
// ---------------------------------------------------------------------------

export interface StatMeta {
  /** English display label. Every tooltip in the game reads this. */
  readonly label: string;
  /**
   * How the stat's numbers READ to a player. Independent of `neutral`, because
   * display and arithmetic are different questions.
   */
  readonly unit: 'flat' | 'percent' | 'multiplier';
  /**
   * Value used when the caller supplies no base.
   *
   * 1 for stats that scale a base quantity elsewhere (yield, speed, cost), so
   * a `mul` composes correctly and an absent stat is a no-op multiplier.
   * 0 for additive stats (flat health, crit chance), where an absent stat is a
   * no-op addend.
   */
  readonly neutral: number;
}

const flat = (label: string): StatMeta => ({ label, unit: 'flat', neutral: 0 });
/** Additive percentage, e.g. crit chance: 0.05 reads "+5%" and starts at 0. */
const pct = (label: string): StatMeta => ({ label, unit: 'percent', neutral: 0 });
/** Percent-of-base: starts at 1, so `add 0.15` reads "+15%" and `mul` works. */
const scale = (label: string): StatMeta => ({ label, unit: 'percent', neutral: 1 });
/** Reads as a multiplier to the player: "Attack Speed x1.25". */
const times = (label: string): StatMeta => ({ label, unit: 'multiplier', neutral: 1 });

/**
 * The single source of truth for stat labels and units.
 *
 * Typed as a total `Record<StatKey, StatMeta>`, so adding a `StatKey` without a
 * label is a compile error rather than a tooltip that says `undefined`.
 */
export const STAT_META: Readonly<Record<StatKey, StatMeta>> = {
  // --- player vitals -------------------------------------------------------
  maxHealth: flat('Max Health'),
  maxEnergy: flat('Max Energy'),
  healthRegen: flat('Health Regen'),
  energyRegen: flat('Energy Regen'),
  moveSpeed: scale('Move Speed'),
  evasion: pct('Evasion'),
  lifesteal: pct('Lifesteal'),
  damageReduction: pct('Damage Reduction'),
  // --- gathering -----------------------------------------------------------
  gatherYield: scale('Gather Yield'),
  gatherSpeed: scale('Gather Speed'),
  gatherEnergyCost: scale('Gather Energy Cost'),
  toolPower: flat('Tool Power'),
  woodYield: scale('Wood Yield'),
  stoneYield: scale('Stone Yield'),
  oreYield: scale('Ore Yield'),
  gemChance: pct('Gem Chance'),
  coalChance: pct('Coal Chance'),
  cropYield: scale('Crop Yield'),
  fishYield: scale('Fish Yield'),
  fishSpeed: scale('Fishing Speed'),
  digYield: scale('Dig Yield'),
  archaeologyChance: pct('Archaeology Chance'),
  // --- combat --------------------------------------------------------------
  attackDamage: flat('Attack Damage'),
  attackSpeed: times('Attack Speed'),
  attackRange: flat('Attack Range'),
  critChance: pct('Crit Chance'),
  critDamage: times('Crit Damage'),
  knockback: scale('Knockback'),
  projectileSpeed: scale('Projectile Speed'),
  projectileCount: flat('Projectile Count'),
  enemyDropRate: scale('Enemy Drop Rate'),
  enemyCoinDrop: scale('Enemy Coin Drop'),
  // --- crafting & production ----------------------------------------------
  craftSpeed: scale('Craft Speed'),
  craftCostReduction: pct('Craft Cost Reduction'),
  smeltSpeed: scale('Smelt Speed'),
  structureSpeed: scale('Structure Speed'),
  structureRange: flat('Structure Range'),
  structureCostReduction: pct('Structure Cost Reduction'),
  automationYield: scale('Automation Yield'),
  droidSpeed: scale('Droid Speed'),
  // --- economy -------------------------------------------------------------
  sellValue: scale('Sell Value'),
  buyCost: scale('Buy Cost'),
  bankInterest: pct('Bank Interest'),
  marketRestockSpeed: scale('Market Restock Speed'),
  gamblingLuck: pct('Gambling Luck'),
  landCost: scale('Land Cost'),
  coinCapacity: flat('Coin Capacity'),
  // --- progression ---------------------------------------------------------
  xpGain: scale('XP Gain'),
  inventorySlots: flat('Inventory Slots'),
  buffDuration: scale('Buff Duration'),
  potionPotency: scale('Potion Potency'),
  scrollPotency: scale('Scroll Potency'),
  shrineCooldown: scale('Shrine Cooldown'),
};

/** Every stat key, in declaration order. Iterated by tests and by the UI. */
export const STAT_KEYS: readonly StatKey[] = Object.keys(STAT_META) as StatKey[];

// ---------------------------------------------------------------------------
// Sources
// ---------------------------------------------------------------------------

export interface ModifierSource {
  /** Shown verbatim in the "where did this number come from" breakdown. */
  readonly label: string;
  readonly mods: readonly Modifier[];
}

// ---------------------------------------------------------------------------
// Applicability
// ---------------------------------------------------------------------------

/**
 * Scope match.
 *
 * A scope is a NARROWING claim, so every field it declares must be positively
 * confirmed by `ctx`. In particular a field present in the scope but absent
 * from `ctx` does NOT match: treating it as a match would make a
 * `{ node: ['tree'] }` yield bonus fire on every gather where the caller
 * forgot to pass the node, silently inflating drops — and worse, two peers
 * whose call sites populate `ctx` differently would compute different stats
 * from identical data. Failing closed keeps the answer a function of the data.
 */
function scopeMatches(scope: ModifierScope, ctx: EvalContext): boolean {
  if (scope.node !== undefined && (ctx.node === undefined || !scope.node.includes(ctx.node))) return false;
  if (scope.item !== undefined && (ctx.item === undefined || !scope.item.includes(ctx.item))) return false;
  if (scope.enemy !== undefined && (ctx.enemy === undefined || !scope.enemy.includes(ctx.enemy))) return false;
  if (scope.structure !== undefined && (ctx.structure === undefined || !scope.structure.includes(ctx.structure))) {
    return false;
  }
  if (scope.biome !== undefined && (ctx.biome === undefined || !scope.biome.includes(ctx.biome))) return false;
  return true;
}

function applies(m: Modifier, ctx: EvalContext, evalCond: (c: Condition) => boolean): boolean {
  if (m.scope !== undefined && !scopeMatches(m.scope, ctx)) return false;
  if (m.when !== undefined) {
    for (const c of m.when) if (!evalCond(c)) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// aggregate
// ---------------------------------------------------------------------------

/**
 * Resolve `sources` into a complete `StatBlock`.
 *
 * Hot path: called on every gather, hit, craft and tooltip open. One pass over
 * the modifiers, no intermediate arrays, and the only unavoidable allocation is
 * the result itself plus small phase accumulators.
 */
export function aggregate(
  sources: readonly ModifierSource[],
  base: Partial<Record<StatKey, number>>,
  ctx: EvalContext,
  evalCond: (c: Condition) => boolean,
): StatBlock {
  const out = {} as Record<StatKey, number>;
  for (const k of STAT_KEYS) {
    const b = base[k];
    out[k] = b === undefined ? STAT_META[k].neutral : b;
  }

  const mul: Partial<Record<StatKey, number>> = {};
  const lower: Partial<Record<StatKey, number>> = {};
  const upper: Partial<Record<StatKey, number>> = {};
  const setTo: Partial<Record<StatKey, number>> = {};

  for (const src of sources) {
    for (const m of src.mods) {
      if (!applies(m, ctx, evalCond)) continue;
      switch (m.op) {
        case 'add':
          out[m.stat] += m.value;
          break;
        case 'mul': {
          const cur = mul[m.stat];
          mul[m.stat] = cur === undefined ? m.value : cur * m.value;
          break;
        }
        case 'min': {
          // Strongest floor wins, so two guarantees compose to the better one.
          const cur = lower[m.stat];
          lower[m.stat] = cur === undefined ? m.value : Math.max(cur, m.value);
          break;
        }
        case 'max': {
          const cur = upper[m.stat];
          upper[m.stat] = cur === undefined ? m.value : Math.min(cur, m.value);
          break;
        }
        case 'set':
          // Last `set` wins. Sources are collected in a documented order, so
          // "last" is stable across peers.
          setTo[m.stat] = m.value;
          break;
        default:
          assertNever(m.op, 'ModifierOp');
      }
    }
  }

  for (const k of STAT_KEYS) {
    const s = setTo[k];
    if (s !== undefined) {
      out[k] = s;
      continue;
    }
    const mv = mul[k];
    if (mv !== undefined) out[k] *= mv;
    const up = upper[k];
    if (up !== undefined) out[k] = Math.min(out[k], up);
    const lo = lower[k];
    if (lo !== undefined) out[k] = Math.max(out[k], lo);
  }

  return out;
}

/**
 * Single-stat fast path, for the many call sites that want one number and would
 * otherwise pay for a 53-field object.
 *
 * Applies the identical phase order as `aggregate`, so the two can never
 * disagree — a property the tests assert directly.
 */
export function statValue(
  sources: readonly ModifierSource[],
  stat: StatKey,
  base: number | undefined,
  ctx: EvalContext,
  evalCond: (c: Condition) => boolean,
): number {
  let value = base === undefined ? STAT_META[stat].neutral : base;
  let mul: number | undefined;
  let lower: number | undefined;
  let upper: number | undefined;
  let setTo: number | undefined;

  for (const src of sources) {
    for (const m of src.mods) {
      if (m.stat !== stat) continue;
      if (!applies(m, ctx, evalCond)) continue;
      switch (m.op) {
        case 'add':
          value += m.value;
          break;
        case 'mul':
          mul = mul === undefined ? m.value : mul * m.value;
          break;
        case 'min':
          lower = lower === undefined ? m.value : Math.max(lower, m.value);
          break;
        case 'max':
          upper = upper === undefined ? m.value : Math.min(upper, m.value);
          break;
        case 'set':
          setTo = m.value;
          break;
        default:
          assertNever(m.op, 'ModifierOp');
      }
    }
  }

  if (setTo !== undefined) return setTo;
  if (mul !== undefined) value *= mul;
  if (upper !== undefined) value = Math.min(value, upper);
  if (lower !== undefined) value = Math.max(value, lower);
  return value;
}

// ---------------------------------------------------------------------------
// Definition lookup — dependency inversion over the content tables
// ---------------------------------------------------------------------------

export interface SkillModsDef {
  readonly mods: readonly Modifier[];
}

export interface ToolPerkDef {
  /** Which cumulative chain in `TOOL_CHAINS` this tool belongs to. */
  readonly chain: ToolChainName;
  /** Index within that chain. Must agree with the chain array. */
  readonly tier: number;
  /** Perks introduced BY THIS TIER only; lower tiers are inherited. */
  readonly perks: readonly Modifier[];
}

export interface AccessoryModsDef {
  readonly mods: readonly Modifier[];
  /** Gating for the whole accessory, e.g. "only at night". */
  readonly when?: readonly Condition[];
  /** Other pieces that must also be equipped for `setBonus` to apply. */
  readonly setWith?: readonly ItemId[];
  readonly setBonus?: readonly Modifier[];
}

/**
 * How `collectSources` reaches the content tables.
 *
 * The inversion is deliberate. `src/data/tools.ts`, `skills.ts` and
 * `accessories.ts` are authored concurrently with this engine, so depending on
 * them directly would block the engine on their arrival and make it
 * untestable in the meantime. Injecting the lookup lets the engine ship and be
 * fully covered against fixtures now, and lets tests exercise perk inheritance
 * and set bonuses without shipping fake content in the real tables.
 */
export interface DefLookup {
  skill(id: SkillId): SkillModsDef | undefined;
  tool(id: ItemId): ToolPerkDef | undefined;
  accessory(id: ItemId): AccessoryModsDef | undefined;
}

/** Safe default: no content known, so no modifiers. Never throws. */
const EMPTY_LOOKUP: DefLookup = {
  skill: () => undefined,
  tool: () => undefined,
  accessory: () => undefined,
};

let lookup: DefLookup = EMPTY_LOOKUP;

/** Installed once at boot by the content registry; also used by tests. */
export function setDefLookup(l: DefLookup): void {
  lookup = l;
}

export function getDefLookup(): DefLookup {
  return lookup;
}

/**
 * Every perk the equipped tier carries, INCLUDING every lower tier's.
 *
 * Tool bonuses are cumulative by design — the Golden Sword's coin-drop perk
 * survives onto every sword above it — so the resolved perk list walks the
 * chain from tier 0 up to the equipped tier. An upgrade can therefore never be
 * a downgrade, which a test asserts as a superset property for every chain.
 */
export function cumulativePerks(id: ItemId, l: DefLookup = lookup): Modifier[] {
  const def = l.tool(id);
  if (def === undefined) return [];
  const chain: readonly ItemId[] = TOOL_CHAINS[def.chain];
  const out: Modifier[] = [];
  const top = Math.min(def.tier, chain.length - 1);
  let sawSelf = false;
  for (let i = 0; i <= top; i++) {
    const at = chain[i];
    if (at === undefined) continue;
    if (at === id) sawSelf = true;
    const lower = at === id ? def : l.tool(at);
    if (lower !== undefined) out.push(...lower.perks);
  }
  // A tool that is not a member of its declared chain still contributes its OWN
  // perks. Without this the loop above silently drops them, because it only ever
  // visits chain members — which made the five elemental rods (dungeon rewards,
  // in no chain) unable to carry a perk at all, and did so invisibly rather than
  // as an error. Inheritance is a chain property; a tool's own perks are not.
  if (!sawSelf) out.push(...def.perks);
  return out;
}

/** Attach an accessory-level gate to each of its modifiers. */
function gated(mods: readonly Modifier[], when: readonly Condition[] | undefined): readonly Modifier[] {
  if (when === undefined || when.length === 0) return mods;
  return mods.map((m) => ({ ...m, when: m.when === undefined ? when : [...m.when, ...when] }));
}

/**
 * Gather every modifier source for a player, in a fixed order:
 *
 *   1. unlocked skills, in canonical `SKILL_IDS` order (NOT unlock order — the
 *      canonical order is identical on every peer regardless of how the player
 *      routed the tree, so the breakdown a tooltip shows is reproducible)
 *   2. equipped tools and weapons, in `GEAR_SLOTS` order, cumulative perks
 *   3. equipped accessories, in `GEAR_SLOTS` order
 *   4. satisfied accessory set bonuses
 *   5. active buffs, in state order
 *   6. the prestige multiplier
 *
 * Order does not change the aggregated numbers (`add` and `mul` commute within
 * their phases), but it does fix the `set`-wins-last tiebreak and the order of
 * the tooltip breakdown, both of which must match across peers.
 */
export function collectSources(state: GameState, playerId: PlayerId): ModifierSource[] {
  const player = state.players[playerId];
  const out: ModifierSource[] = [];
  if (player === undefined) return out;
  const l = lookup;

  for (const id of SKILL_IDS) {
    if (!player.skills.includes(id)) continue;
    const def = l.skill(id);
    if (def !== undefined && def.mods.length > 0) out.push({ label: `Skill: ${id}`, mods: def.mods });
  }

  for (const slot of GEAR_SLOTS) {
    const id = player.gear[slot];
    if (id === undefined) continue;
    const perks = cumulativePerks(id, l);
    if (perks.length > 0) out.push({ label: id, mods: perks });
  }

  const equipped = new Set<ItemId>();
  for (const slot of GEAR_SLOTS) {
    const id = player.gear[slot];
    if (id !== undefined) equipped.add(id);
  }

  for (const slot of GEAR_SLOTS) {
    const id = player.gear[slot];
    if (id === undefined) continue;
    const def = l.accessory(id);
    if (def === undefined || def.mods.length === 0) continue;
    out.push({ label: id, mods: gated(def.mods, def.when) });
  }

  for (const slot of GEAR_SLOTS) {
    const id = player.gear[slot];
    if (id === undefined) continue;
    const def = l.accessory(id);
    if (def === undefined || def.setBonus === undefined || def.setWith === undefined) continue;
    let complete = true;
    for (const piece of def.setWith) {
      if (!equipped.has(piece)) {
        complete = false;
        break;
      }
    }
    if (complete) out.push({ label: `${id} (set)`, mods: gated(def.setBonus, def.when) });
  }

  for (const buff of player.buffs) {
    if (buff.mods.length > 0) out.push({ label: buff.source, mods: buff.mods });
  }

  if (player.prestige > 0) {
    const factor = 1 + BALANCE.prestige.bonusPerLevel * player.prestige;
    out.push({
      label: `Prestige ${player.prestige}`,
      mods: [
        { stat: 'gatherYield', op: 'mul', value: factor },
        { stat: 'xpGain', op: 'mul', value: factor },
      ],
    });
  }

  return out;
}

/** Player base values that live in state or balance rather than in modifiers. */
function baseFor(state: GameState, playerId: PlayerId): Partial<Record<StatKey, number>> {
  const p = state.players[playerId];
  if (p === undefined) return {};
  return {
    maxHealth: p.maxHealthBase,
    maxEnergy: p.maxEnergyBase,
    healthRegen: BALANCE.player.healthRegenPerSec,
    energyRegen: BALANCE.player.energyRegenPerSec,
    critChance: BALANCE.combat.baseCritChance,
    critDamage: BALANCE.combat.baseCritDamage,
  };
}

export function effectiveStats(state: GameState, playerId: PlayerId, ctx: EvalContext = {}): StatBlock {
  return aggregate(collectSources(state, playerId), baseFor(state, playerId), ctx, (c) =>
    evalCondition(state, playerId, c),
  );
}

// ---------------------------------------------------------------------------
// Presentation
// ---------------------------------------------------------------------------

/** Trim float noise without dragging in a formatting library. */
function num(v: number): string {
  if (!Number.isFinite(v)) return String(v);
  return String(Number(v.toFixed(4)));
}

function renderValue(unit: StatMeta['unit'], v: number, signed: boolean): string {
  const sign = signed && v >= 0 ? '+' : '';
  switch (unit) {
    case 'percent':
      return `${sign}${num(v * 100)}%`;
    case 'multiplier':
      return `${sign}${num(v)}×`;
    case 'flat':
      return `${sign}${num(v)}`;
    default:
      return assertNever(unit, 'StatMeta.unit');
  }
}

/**
 * The human string behind every tooltip in the game.
 *
 * One implementation for items, structures, skills, buffs, blessings and set
 * bonuses. That is why "comprehensive tooltips everywhere" is a day of work
 * rather than a month: content authors write `Modifier[]` and get prose free.
 */
export function formatModifier(m: Modifier): string {
  const meta = STAT_META[m.stat];
  switch (m.op) {
    case 'add':
      return `${renderValue(meta.unit, m.value, true)} ${meta.label}`;
    case 'mul':
      return `${meta.label} ×${num(m.value)}`;
    case 'min':
      return `${meta.label} at least ${renderValue(meta.unit, m.value, false)}`;
    case 'max':
      return `${meta.label} at most ${renderValue(meta.unit, m.value, false)}`;
    case 'set':
      return `${meta.label} = ${renderValue(meta.unit, m.value, false)}`;
    default:
      return assertNever(m.op, 'ModifierOp');
  }
}

/** Per-source breakdown for the tooltip that shows WHERE a number came from. */
export function explainStat(
  sources: readonly ModifierSource[],
  stat: StatKey,
  ctx: EvalContext,
  evalCond: (c: Condition) => boolean,
): { label: string; op: ModifierOp; value: number }[] {
  const out: { label: string; op: ModifierOp; value: number }[] = [];
  for (const src of sources) {
    for (const m of src.mods) {
      if (m.stat !== stat) continue;
      if (!applies(m, ctx, evalCond)) continue;
      out.push({ label: src.label, op: m.op, value: m.value });
    }
  }
  return out;
}
