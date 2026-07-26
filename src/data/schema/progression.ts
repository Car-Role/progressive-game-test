/**
 * Tool, skill and feat schemas. FROZEN after Wave 0.
 */

import type { SpriteName } from '../../generated/assets.gen';
import type {
  FeatId,
  GearSlot,
  ItemId,
  SkillCategory,
  SkillId,
  StatCounterId,
  ToolChainName,
} from '../ids';
import type { GameEventKind } from '../../core/Events';
import type { Condition, Described, Modifier, Reward } from './effects';

// ---------------------------------------------------------------------------
// Tools & weapons
// ---------------------------------------------------------------------------

/**
 * A named perk attached to a tool tier.
 *
 * Perks are INHERITED CUMULATIVELY: `effectivePerks(tier)` walks the chain from
 * tier 0 up to the equipped tier and unions everything found. That is why the
 * chain arrays in `ids/equipment.ts` are ordered and why a test asserts tier N's
 * perk set is a superset of tier N-1's for every chain. Without inheritance a
 * player would *lose* the golden pickaxe's coin-drop when upgrading, which reads
 * as a bug and punishes progression.
 */
export interface ToolPerk extends Described {
  readonly id: string;
  readonly mods: readonly Modifier[];
}

export interface ToolDef extends Described {
  readonly id: ItemId;
  readonly sprite: SpriteName;
  readonly slot: GearSlot;
  /** Which cumulative chain this belongs to. */
  readonly chain: ToolChainName;
  /** Position in the chain, 0-based. Must match the chain array index. */
  readonly tier: number;
  /**
   * Harvest strength. A node needs `power >= node.tier` to be harvestable at
   * all, and higher power reduces hits required.
   */
  readonly power: number;
  /** Melee/ranged damage. 0 for pure gathering tools. */
  readonly damage: number;
  /** Energy consumed per swing, before modifiers. */
  readonly energy: number;
  readonly value: number;
  /** Perks introduced AT this tier. Lower tiers' perks are inherited. */
  readonly perks: readonly ToolPerk[];
  /** Absent for tools obtained as rewards rather than crafted. */
  readonly recipe?: string;
  readonly unlockedBy?: SkillId;
}

/** Ranged and elemental weapon behaviour, kept separate from stats. */
export interface WeaponBehavior {
  readonly kind: 'melee' | 'projectile' | 'beam' | 'area';
  /** Arc in degrees for melee; ignored otherwise. */
  readonly arc?: number;
  readonly range: number;
  readonly projectileSprite?: SpriteName;
  readonly projectileSpeed?: number;
  readonly pierce?: number;
  readonly element: 'physical' | 'fire' | 'ice' | 'thunder' | 'necro' | 'void';
}

export interface WeaponDef extends ToolDef {
  readonly behavior: WeaponBehavior;
}

// ---------------------------------------------------------------------------
// Skills
// ---------------------------------------------------------------------------

export interface SkillDef extends Described {
  readonly id: SkillId;
  readonly category: SkillCategory;
  readonly icon: SpriteName;
  /** Position within the category's 4x4 grid. Drives adjacency. */
  readonly col: number;
  readonly row: number;
  /**
   * Passive bonuses granted on unlock.
   *
   * Note what is NOT here: a list of unlocked recipes. Recipes declare their own
   * `unlockedBy`, so the relationship lives in one place and cannot fall out of
   * step. The skill tooltip derives "unlocks: Steel Bar, Forge" by filtering
   * recipes and structures — data, computed, never hand-maintained.
   */
  readonly mods: readonly Modifier[];
  /**
   * Nodes that must be unlocked first.
   *
   * Normally computed from grid adjacency, so this is only for the deliberate
   * exceptions — the four roots (empty) and any cross-category bridge.
   */
  readonly prereq?: readonly SkillId[];
  /** True for the four roots, which need no prerequisite. */
  readonly isRoot?: boolean;
}

// ---------------------------------------------------------------------------
// Feats
// ---------------------------------------------------------------------------

/**
 * An achievement with a tangible reward.
 *
 * Feats exist specifically to answer "what is there to do at the end?" — the
 * headline complaint about the game this one succeeds. So every feat pays out
 * something usable, never just a badge.
 */
export interface FeatDef extends Described {
  readonly id: FeatId;
  readonly icon: SpriteName;
  /** Hidden feats are not listed until earned, for discovery moments. */
  readonly hidden?: boolean;
  readonly trigger: FeatTrigger;
  readonly rewards: readonly Reward[];
}

export type FeatTrigger =
  /** A tracked counter reaching a threshold. Every StatCounterId is a free hook. */
  | { readonly kind: 'stat'; readonly key: StatCounterId; readonly n: number }
  /** An event occurring a number of times. */
  | { readonly kind: 'event'; readonly event: GameEventKind; readonly times: number }
  /** An arbitrary state predicate, checked when any of `on` fires. */
  | { readonly kind: 'condition'; readonly all: readonly Condition[]; readonly on: readonly GameEventKind[] };

// ---------------------------------------------------------------------------
// Curves
// ---------------------------------------------------------------------------

/**
 * XP required to reach a given level.
 *
 * Declared as a curve description rather than a 65-entry table so it can be
 * tuned in one place and asserted by a test ("level 65 is reachable at N total
 * XP, and no single level costs more than X% of the total"). A hand-written
 * table invites the exponential blow-up that made the original's late game a
 * grind.
 */
export interface XpCurve {
  readonly base: number;
  readonly exponent: number;
  readonly flatPerLevel: number;
  /** Soft cap: growth is linear beyond this level, not exponential. */
  readonly linearAfter: number;
}

/**
 * Land price curve, per biome.
 *
 * Also deliberately soft-capped. The original's cost scaling is the single most
 * cited reason players stopped before the endgame.
 */
export interface LandCostCurve {
  readonly base: number;
  readonly growth: number;
  readonly linearAfter: number;
  readonly hardModeMultiplier: number;
}
