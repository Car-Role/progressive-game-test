/**
 * Item, resource, recipe, consumable and accessory schemas. FROZEN after Wave 0.
 */

import type { SpriteName } from '../../generated/assets.gen';
import type { I18nKey } from '../../core/types';
import type {
  AccessoryId,
  BiomeId,
  ConsumableId,
  GearSlot,
  ItemId,
  NodeId,
  ResourceId,
  SkillId,
  StructureId,
} from '../ids';
import type { CraftStation } from '../ids/world';
import type { Condition, Described, EffectSpec, Modifier } from './effects';

/**
 * Resource tier, 0-5. Gates which tool can harvest it and roughly tracks the
 * progression curve; the market's base price is derived from it, so a mis-tiered
 * resource shows up as an economy test failure rather than as a silent exploit.
 */
export type Tier = 0 | 1 | 2 | 3 | 4 | 5;

export interface ResourceDef extends Described {
  readonly id: ResourceId;
  readonly sprite: SpriteName;
  readonly tier: Tier;
  /** Base market value in coins. Sell price is this times wallet modifiers. */
  readonly value: number;
  /** Max per inventory slot. */
  readonly stack: number;
  /** false for crafted intermediates; true for anything picked up in the world. */
  readonly isRaw: boolean;
  /** Biomes this appears in at all. Empty = available everywhere. */
  readonly biomes: readonly BiomeId[];
  /** Museum bundle slots this can fill, if any. */
  readonly donatable?: boolean;
}

/** A weighted drop entry. Shared by nodes, enemies and chests. */
export interface DropEntry {
  readonly item: ItemId;
  readonly min: number;
  readonly max: number;
  /** 0..1. Rolled independently of other entries unless `oneOf` groups them. */
  readonly chance: number;
  /**
   * Entries sharing a group are mutually exclusive and rolled as one weighted
   * pick. Used for gems, where a rock yields at most one.
   */
  readonly oneOf?: string;
  /** Only drops when every condition holds — e.g. coal needs the Geology skill. */
  readonly when?: readonly Condition[];
}

/** A harvestable thing that stands in the world. */
export interface ResourceNodeDef extends Described {
  readonly id: NodeId;
  readonly sprite: SpriteName;
  readonly tier: Tier;
  /** Which tool chain can harvest it. `hands` means no tool needed. */
  readonly tool: 'pickaxe' | 'axe' | 'shovel' | 'fishing_rod' | 'hands';
  /** Hits to deplete, before toolPower. */
  readonly hp: number;
  /** Energy per hit. */
  readonly energy: number;
  readonly drops: readonly DropEntry[];
  /** Ticks until it regrows. The host schedules the respawn. */
  readonly respawnTicks: number;
  /** Footprint in tiles; trees are 1x2 so they read as taller than the player. */
  readonly size: readonly [number, number];
  readonly biomes: readonly BiomeId[];
  /** Relative spawn weight during worldgen within its biome. */
  readonly weight: number;
  readonly xp: number;
}

// ---------------------------------------------------------------------------
// Recipes
// ---------------------------------------------------------------------------

export interface RecipeDef extends Described {
  /** Stable id; also the value carried by `CraftCmd.recipe`. */
  readonly id: string;
  readonly station: CraftStation;
  readonly inputs: readonly { readonly item: ItemId; readonly n: number }[];
  readonly outputs: readonly { readonly item: ItemId; readonly n: number }[];
  /** Ticks to complete. 0 = instant, for hand-crafting. */
  readonly ticks: number;
  readonly xp: number;
  /**
   * Skill that reveals this recipe. Absent = available from the start.
   *
   * Being a data field is the whole point: "skill unlocks recipe" needs no
   * branch anywhere in CraftingSystem, and the skill tooltip can list what it
   * unlocks by filtering this field.
   */
  readonly unlockedBy?: SkillId;
  /** Extra gating beyond the skill, e.g. a dungeon cleared. */
  readonly requires?: readonly Condition[];
  /** Category for the crafting UI's grouping. */
  readonly group: 'material' | 'tool' | 'weapon' | 'gear' | 'structure' | 'consumable' | 'special';
}

/**
 * Smelting is expressed as ordinary recipes with `station: 'furnace'` rather
 * than a parallel mechanism, so one crafting path, one queue, one set of tests.
 */

// ---------------------------------------------------------------------------
// Consumables
// ---------------------------------------------------------------------------

export interface ConsumableDef extends Described {
  readonly id: ConsumableId;
  readonly sprite: SpriteName;
  readonly kind: 'food' | 'potion' | 'scroll';
  readonly value: number;
  readonly stack: number;
  /** Applied in order on use. */
  readonly use: readonly EffectSpec[];
  /** Ticks before the same item can be used again. Keyed by `kind`, so a
   *  potion cooldown does not block eating. */
  readonly cooldownTicks: number;
  readonly unlockedBy?: SkillId;
}

// ---------------------------------------------------------------------------
// Accessories
// ---------------------------------------------------------------------------

export interface AccessoryDef extends Described {
  readonly id: AccessoryId;
  readonly sprite: SpriteName;
  readonly slot: GearSlot;
  /** Within-slot tier, for the "is this an upgrade?" comparison in tooltips. */
  readonly tier: number;
  readonly value: number;
  readonly mods: readonly Modifier[];
  /** Conditional gear — e.g. a ring that only works at night. */
  readonly when?: readonly Condition[];
  /** Wearing every item in the set adds `setBonus`. */
  readonly setWith?: readonly AccessoryId[];
  readonly setBonus?: readonly Modifier[];
  /** Not craftable; obtained from this source. Shown in the tooltip so a player
   *  is never left wondering where an item comes from. */
  readonly source?: I18nKey;
}

// ---------------------------------------------------------------------------
// Loot tables — shared by chests, enemies, dig spots and fishing
// ---------------------------------------------------------------------------

export interface LootTableDef {
  readonly id: string;
  readonly entries: readonly DropEntry[];
  /** Guaranteed number of independent rolls of the table. */
  readonly rolls: number;
}

/** Where a structure may be placed. Validated on the host. */
export interface PlacementRule {
  readonly on: 'land' | 'water' | 'shore' | 'any';
  /** Must sit adjacent to one of these to function, e.g. Offshore Drill. */
  readonly adjacentTo?: readonly ('water' | 'land')[];
  /** Max instances in the world; absent = unlimited. Museum is 1. */
  readonly maxCount?: number;
  /** Must be on an owned land parcel. Almost always true. */
  readonly requiresOwned: boolean;
  readonly footprint: readonly [number, number];
  readonly blocksMovement: boolean;
  readonly forbidNear?: readonly StructureId[];
}
