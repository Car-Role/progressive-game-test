/**
 * The Modifier / Condition / StatKey vocabulary. FROZEN after Wave 0.
 *
 * This is the most load-bearing file in the data layer. Skills, tool perks,
 * gear stats, potion buffs, shrine blessings, prestige multipliers and AoE
 * structure auras are ALL `Modifier[]`, aggregated by one function. The payoff
 * compounds:
 *
 *   - "Skill unlocks recipe" is a data field, not a branch in CraftingSystem.
 *   - Comprehensive tooltips for every item/structure/skill/buff come from one
 *     `formatModifier()` — a day of work instead of a month.
 *   - Rebalancing is editing numbers in a data file, with tests that assert the
 *     curves rather than the constants.
 *
 * If a new mechanic needs a `if (skill === 'geology')` branch somewhere, that
 * is a signal to add a StatKey here instead.
 */

import type { BiomeId, EnemyId, NodeId, StructureId, WeatherId } from '../ids/world';
import type { ItemId } from '../ids';
import type { SkillId, StatCounterId } from '../ids';
import type { I18nKey } from '../../core/types';

// ---------------------------------------------------------------------------
// StatKey — every number in the game that anything is allowed to influence
// ---------------------------------------------------------------------------

/**
 * Deliberately over-declared. An unused key costs nothing; discovering mid-build
 * that a stat isn't modifiable costs an interface change that re-typechecks the
 * world (and, in this build, invalidates parallel agents' work).
 */
export type StatKey =
  // --- player vitals -------------------------------------------------------
  | 'maxHealth'
  | 'maxEnergy'
  | 'healthRegen'
  | 'energyRegen'
  | 'moveSpeed'
  | 'evasion'
  | 'lifesteal'
  | 'damageReduction'
  // --- gathering -----------------------------------------------------------
  | 'gatherYield'
  | 'gatherSpeed'
  | 'gatherEnergyCost'
  | 'toolPower'
  | 'woodYield'
  | 'stoneYield'
  | 'oreYield'
  | 'gemChance'
  | 'coalChance'
  | 'cropYield'
  | 'fishYield'
  | 'fishSpeed'
  | 'digYield'
  | 'archaeologyChance'
  // --- combat --------------------------------------------------------------
  | 'attackDamage'
  | 'attackSpeed'
  | 'attackRange'
  | 'critChance'
  | 'critDamage'
  | 'knockback'
  | 'projectileSpeed'
  | 'projectileCount'
  | 'enemyDropRate'
  | 'enemyCoinDrop'
  // --- crafting & production ----------------------------------------------
  | 'craftSpeed'
  | 'craftCostReduction'
  | 'smeltSpeed'
  | 'structureSpeed'
  | 'structureRange'
  | 'structureCostReduction'
  | 'automationYield'
  | 'droidSpeed'
  // --- economy -------------------------------------------------------------
  | 'sellValue'
  | 'buyCost'
  | 'bankInterest'
  | 'marketRestockSpeed'
  | 'gamblingLuck'
  | 'landCost'
  | 'coinCapacity'
  // --- progression ---------------------------------------------------------
  | 'xpGain'
  | 'inventorySlots'
  | 'buffDuration'
  | 'potionPotency'
  | 'scrollPotency'
  | 'shrineCooldown';

/**
 * How a modifier composes with others touching the same stat.
 *
 * Order of application is fixed and total: all `add`, then all `mul`, then
 * `min`/`max` clamps, then `set` (which wins outright). Fixing the order is what
 * makes aggregation deterministic — and determinism here is not cosmetic, it is
 * required for multiplayer convergence, since two peers must compute the same
 * effective stats from the same modifier set.
 */
export type ModifierOp = 'add' | 'mul' | 'min' | 'max' | 'set';

export interface Modifier {
  readonly stat: StatKey;
  readonly op: ModifierOp;
  readonly value: number;
  /** Applies only when every condition holds. Absent = always. */
  readonly when?: readonly Condition[];
  /**
   * Scopes the modifier to a subset of targets. A `gatherYield` modifier tagged
   * `{ node: 'tree' }` only fires when chopping trees. This is how one stat key
   * serves both "all gathering" and "trees specifically".
   */
  readonly scope?: ModifierScope;
}

export interface ModifierScope {
  readonly node?: readonly NodeId[];
  readonly item?: readonly ItemId[];
  readonly enemy?: readonly EnemyId[];
  readonly structure?: readonly StructureId[];
  readonly biome?: readonly BiomeId[];
}

// ---------------------------------------------------------------------------
// Condition — one evaluator, used by modifiers, quests, puzzles, feats, recipes
// ---------------------------------------------------------------------------

/**
 * Conditions gate modifiers, quest availability, puzzle stages, feat triggers
 * and recipe visibility. Because it is one union with one evaluator, a new
 * gating rule becomes available to all five subsystems at once.
 */
export type Condition =
  | { readonly c: 'hasSkill'; readonly skill: SkillId }
  | { readonly c: 'hasItem'; readonly item: ItemId; readonly n?: number }
  | { readonly c: 'hasStructure'; readonly structure: StructureId; readonly n?: number }
  | { readonly c: 'level'; readonly min: number }
  | { readonly c: 'inBiome'; readonly biome: BiomeId }
  | { readonly c: 'ownsLand'; readonly land: number }
  | { readonly c: 'landsOwned'; readonly min: number }
  | { readonly c: 'isNight' }
  | { readonly c: 'isDay' }
  | { readonly c: 'weather'; readonly weather: WeatherId }
  | { readonly c: 'healthBelow'; readonly frac: number }
  | { readonly c: 'energyAbove'; readonly frac: number }
  | { readonly c: 'stat'; readonly key: StatCounterId; readonly min: number }
  | { readonly c: 'puzzleSolved'; readonly puzzle: string }
  | { readonly c: 'dungeonCleared'; readonly dungeon: string }
  | { readonly c: 'questDone'; readonly quest: string }
  | { readonly c: 'prestigeAtLeast'; readonly n: number }
  /** Composites, so a condition list is a full boolean algebra. */
  | { readonly c: 'not'; readonly of: Condition }
  | { readonly c: 'anyOf'; readonly of: readonly Condition[] };

// ---------------------------------------------------------------------------
// Rewards — one grant path for puzzles, quests, feats, bundles and bosses
// ---------------------------------------------------------------------------

/**
 * Five subsystems award things. Sharing this union means one
 * `grantRewards(rewards, playerId)` implementation with five callers, rather
 * than five near-identical grant paths that drift apart.
 */
export type Reward =
  | { readonly r: 'item'; readonly item: ItemId; readonly n: number }
  | { readonly r: 'coins'; readonly n: number }
  | { readonly r: 'xp'; readonly n: number }
  | { readonly r: 'skillPoint'; readonly n: number }
  | { readonly r: 'maxHealth'; readonly n: number }
  | { readonly r: 'unlockLand'; readonly land: number }
  | { readonly r: 'unlockRecipe'; readonly recipe: string }
  | { readonly r: 'buff'; readonly mods: readonly Modifier[]; readonly ticks: number; readonly tag: BuffTag }
  | { readonly r: 'lootTable'; readonly table: string; readonly rolls: number }
  | { readonly r: 'feat'; readonly feat: string };

/**
 * Buff identity for stacking rules. Two buffs sharing a tag refresh rather than
 * stack, which is what stops a player from queueing eight shrine blessings.
 */
export type BuffTag =
  | 'potion'
  | 'food'
  | 'scroll'
  | 'shrine'
  | 'set'
  | 'weather'
  | 'prestige'
  | 'aura'
  | 'boss';

// ---------------------------------------------------------------------------
// Effects — the imperative half, used by consumables and puzzle rewards
// ---------------------------------------------------------------------------

export type Element = 'physical' | 'fire' | 'ice' | 'thunder' | 'necro' | 'void';

export type EffectSpec =
  | { readonly e: 'heal'; readonly n: number }
  | { readonly e: 'energy'; readonly n: number }
  | { readonly e: 'buff'; readonly mods: readonly Modifier[]; readonly ticks: number; readonly tag: BuffTag }
  | { readonly e: 'damageArea'; readonly radius: number; readonly dmg: number; readonly element: Element }
  | { readonly e: 'spawnNodes'; readonly node: NodeId; readonly n: number; readonly radius: number }
  | { readonly e: 'teleport'; readonly to: 'spawn' | 'portal' }
  | { readonly e: 'reveal'; readonly radius: number }
  | { readonly e: 'growCrops'; readonly radius: number }
  | { readonly e: 'summonBoss'; readonly boss: EnemyId }
  | { readonly e: 'transformEnemies'; readonly radius: number };

// ---------------------------------------------------------------------------
// Aggregation contract
// ---------------------------------------------------------------------------

/** Resolved stats, ready to read. Produced by `aggregate()` in Wave 1. */
export type StatBlock = Readonly<Record<StatKey, number>>;

/**
 * Everything `aggregate()` needs to evaluate `Modifier.when` and
 * `Modifier.scope`. Passed explicitly rather than read from global state so the
 * function stays pure and cheap to unit-test.
 */
export interface EvalContext {
  readonly node?: NodeId;
  readonly item?: ItemId;
  readonly enemy?: EnemyId;
  readonly structure?: StructureId;
  readonly biome?: BiomeId;
}

/** Human-readable label + description, resolved through the i18n table. */
export interface Described {
  readonly name: I18nKey;
  readonly desc: I18nKey;
}
