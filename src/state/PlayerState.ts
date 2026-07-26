/**
 * Per-player state. FROZEN after Wave 0.
 *
 * Individual, not shared: inventory, gear, coins, XP, level, skill tree and
 * quest progress. This is what lets two co-op players specialise — one routes
 * the skill tree through Industry, the other through Magic — and complement
 * each other. The world they build in is shared; who they become is not.
 *
 * XP is credited to whoever performed the action, which is why `StructureJob`
 * carries an owner seat: a station's output cannot be used to farm XP for a
 * player who did not queue the work.
 */

import type { AssertJson, Dir, EntityId, LandIndex, PlayerId, PlayerNum, Tick } from '../core/types';
import type { BuffTag, Modifier } from '../data/schema/effects';
import type { FeatId, GearSlot, ItemId, QuestId, SkillId, StatCounterId } from '../data/ids';

/**
 * One inventory slot. Null-free representation (absent slot = empty) is avoided
 * deliberately: fixed-length arrays with explicit nulls keep drag-and-drop
 * indices stable, which matters because slot index is what the network protocol
 * sends for a move.
 */
export interface InventorySlot {
  item: ItemId;
  n: number;
}

export interface ActiveBuff {
  /** Which effect granted it, for the stacking rule. Same tag refreshes. */
  tag: BuffTag;
  mods: Modifier[];
  expiresAt: Tick;
  /** Source label, purely for the tooltip. */
  source: string;
}

export interface QuestProgress {
  state: 'available' | 'active' | 'complete';
  /** One counter per objective, index-aligned with the quest's objectives. */
  counters: number[];
  /** Current dialogue node, so a conversation survives a reload. */
  node: string | null;
}

export interface PlayerState {
  readonly id: PlayerId;
  /** 1-based seat. Also the entity-id namespace, so it must never change. */
  readonly num: PlayerNum;
  name: string;
  /** Index into the character sprite roster. */
  avatar: number;

  // --- position (predicted locally, reconciled against the host) ------------
  x: number;
  y: number;
  facing: Dir;
  /** Land the player currently stands on; drives interest management. */
  land: LandIndex;

  // --- vitals --------------------------------------------------------------
  health: number;
  /** Base max, before modifiers. Heart Containers raise this permanently. */
  maxHealthBase: number;
  energy: number
  maxEnergyBase: number;

  // --- progression ---------------------------------------------------------
  level: number;
  xp: number;
  skillPoints: number;
  /** Unlocked skills. Order is unlock order, which the UI shows. */
  skills: SkillId[];
  feats: FeatId[];
  /** Permanent multiplier carried across New Game+. */
  prestige: number;

  // --- inventory & gear ----------------------------------------------------
  /**
   * Fixed length = base slots + backpack bonus. Trailing nulls are real: a
   * shrinking backpack must not silently delete items, so BuildSystem refuses
   * an unequip that would orphan a slot.
   */
  inventory: (InventorySlot | null)[];
  /** Hotbar entries reference inventory indices, not items. */
  hotbar: (number | null)[];
  gear: Partial<Record<GearSlot, ItemId>>;
  coins: number;
  /** Coins deposited in banks; earns interest, safe from the death penalty. */
  banked: number;

  // --- transient -----------------------------------------------------------
  buffs: ActiveBuff[];
  /** Tick the player may next act, per action kind. */
  cooldowns: Record<string, number>;
  /** Currently interacting with this structure, if any. */
  usingStructure: EntityId | null;

  // --- content progress ----------------------------------------------------
  quests: Partial<Record<QuestId, QuestProgress>>;
  stats: Record<StatCounterId, number>;
  /**
   * Attempts per archaeology item, backing the pity guarantee. The original's
   * sub-0.01% drop rates were its most criticised design; here an item is
   * GUARANTEED once `attempts >= pityAt`, and that is testable as pure math.
   */
  archaeologyAttempts: Record<string, number>;

  // --- session -------------------------------------------------------------
  /** false while a peer is disconnected but still holds a seat for reconnect. */
  connected: boolean;
  /** Tick of last input, used to time out an abandoned seat. */
  lastSeenAt: Tick;
}

/** Compile-time proof a player can be snapshotted. Do not remove. */
export type _PlayerStateIsJson = AssertJson<PlayerState>;
