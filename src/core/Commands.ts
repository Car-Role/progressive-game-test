/**
 * The intent vocabulary. FROZEN after Wave 0.
 *
 * This file is the multiplayer seam, and the reason multiplayer is not bolted
 * on: a Command is simultaneously
 *
 *   - the only way UI mutates the game (panels dispatch, never call systems),
 *   - the payload the network sends to the host, and
 *   - the unit the host validates and rebroadcasts.
 *
 * Because those three are the same type, a feature that works in single-player
 * is already networked, and a feature the host cannot validate cannot exist.
 *
 * Deliberately over-declared. An unused variant costs nothing; discovering at
 * Wave 3 that a command is missing costs an edit to a frozen file, which
 * re-typechecks the world and invalidates parallel agents' work.
 */

import type { Dir, EntityId, LandIndex, PlayerId, Tick } from './types';
import type {
  BossId,
  BundleId,
  DungeonId,
  GearSlot,
  ItemId,
  PuzzleId,
  QuestId,
  SkillId,
  StructureId,
} from '../data/ids';

// ---------------------------------------------------------------------------
// Movement & input
// ---------------------------------------------------------------------------

/**
 * One frame of movement intent. Carries `seq` so the host can acknowledge it
 * and the client can discard predicted inputs up to that sequence — that
 * acknowledgement is the whole basis of reconciliation.
 */
export interface MoveCmd {
  readonly t: 'Move';
  readonly seq: number;
  /** Normalized axis input, -1..1. Not a position: sending positions lets a
   *  client teleport, sending intent lets the host validate speed. */
  readonly dx: number;
  readonly dy: number;
  readonly facing: Dir;
  readonly dt: number;
}

export interface DashCmd {
  readonly t: 'Dash';
  readonly seq: number;
  readonly facing: Dir;
}

// ---------------------------------------------------------------------------
// Gathering & world interaction
// ---------------------------------------------------------------------------

export interface HarvestCmd {
  readonly t: 'Harvest';
  readonly node: EntityId;
}

export interface FishCmd {
  readonly t: 'Fish';
  readonly spot: EntityId;
}

export interface DigCmd {
  readonly t: 'Dig';
  readonly tx: number;
  readonly ty: number;
}

export interface PlantSeedCmd {
  readonly t: 'PlantSeed';
  readonly seed: ItemId;
  readonly tx: number;
  readonly ty: number;
}

export interface HarvestCropCmd {
  readonly t: 'HarvestCrop';
  readonly crop: EntityId;
}

export interface PickUpCmd {
  readonly t: 'PickUp';
  readonly drop: EntityId;
}

export interface InteractCmd {
  readonly t: 'Interact';
  readonly target: EntityId;
}

// ---------------------------------------------------------------------------
// Crafting & inventory
// ---------------------------------------------------------------------------

export interface CraftCmd {
  readonly t: 'Craft';
  readonly recipe: string;
  /** Bulk crafting is a first-class QoL requirement, not a loop over Craft. */
  readonly count: number;
  /** null = hand-crafted from the inventory. */
  readonly station: EntityId | null;
}

export interface CancelJobCmd {
  readonly t: 'CancelJob';
  readonly station: EntityId;
}

export interface MoveItemCmd {
  readonly t: 'MoveItem';
  readonly from: number;
  readonly to: number;
  /** Partial move for split-stack; absent = whole stack. */
  readonly n?: number;
}

export interface DropItemCmd {
  readonly t: 'DropItem';
  readonly slot: number;
  readonly n: number;
}

export interface UseItemCmd {
  readonly t: 'UseItem';
  readonly slot: number;
}

export interface EquipCmd {
  readonly t: 'Equip';
  readonly slot: number;
}

export interface UnequipCmd {
  readonly t: 'Unequip';
  readonly gear: GearSlot;
}

export interface SetHotbarCmd {
  readonly t: 'SetHotbar';
  readonly index: number;
  readonly invSlot: number | null;
}

export interface SortInventoryCmd {
  readonly t: 'SortInventory';
}

export interface DepositCmd {
  readonly t: 'Deposit';
  readonly container: EntityId;
  readonly slot: number;
  readonly n: number;
}

export interface WithdrawCmd {
  readonly t: 'Withdraw';
  readonly container: EntityId;
  readonly item: ItemId;
  readonly n: number;
}

// ---------------------------------------------------------------------------
// Building
// ---------------------------------------------------------------------------

export interface BuildCmd {
  readonly t: 'Build';
  readonly def: StructureId;
  readonly tx: number;
  readonly ty: number;
}

/** Any structure may be demolished — the original's refusal to allow this on
 *  quest structures was among its most-cited frustrations. */
export interface DemolishCmd {
  readonly t: 'Demolish';
  readonly structure: EntityId;
}

export interface ApplyNuclearCmd {
  readonly t: 'ApplyNuclear';
  readonly structure: EntityId;
}

export interface CollectOutputCmd {
  readonly t: 'CollectOutput';
  readonly structure: EntityId;
}

export interface BuyLandCmd {
  readonly t: 'BuyLand';
  readonly land: LandIndex;
}

export interface BuildBridgeCmd {
  readonly t: 'BuildBridge';
  readonly tx: number;
  readonly ty: number;
}

export interface LandfillCmd {
  readonly t: 'Landfill';
  readonly tx: number;
  readonly ty: number;
}

// ---------------------------------------------------------------------------
// Combat
// ---------------------------------------------------------------------------

/**
 * A swing or shot. `seq` and `atTick` exist for lag compensation: the host
 * rewinds enemy positions to `atTick` (within a bounded window) before testing
 * the hit, so a non-host player is not punished for their latency. Without this
 * the host has a permanent 0-latency advantage.
 */
export interface AttackCmd {
  readonly t: 'Attack';
  readonly seq: number;
  readonly atTick: Tick;
  readonly facing: Dir;
  /** Client's hit candidates. Advisory only — the host re-tests them. */
  readonly hits: readonly EntityId[];
}

export interface UseRodCmd {
  readonly t: 'UseRod';
  readonly seq: number;
  readonly tx: number;
  readonly ty: number;
}

export interface RespawnCmd {
  readonly t: 'Respawn';
}

// ---------------------------------------------------------------------------
// Progression
// ---------------------------------------------------------------------------

export interface UnlockSkillCmd {
  readonly t: 'UnlockSkill';
  readonly skill: SkillId;
}

export interface ClaimFeatCmd {
  readonly t: 'ClaimFeat';
  readonly feat: string;
}

export interface PrestigeCmd {
  readonly t: 'Prestige';
  /** Explicit confirmation token so a stray click cannot reset a world. */
  readonly confirm: 'PRESTIGE';
}

// ---------------------------------------------------------------------------
// Economy
// ---------------------------------------------------------------------------

export interface SellCmd {
  readonly t: 'Sell';
  readonly market: EntityId;
  readonly slot: number;
  readonly n: number;
}

export interface BuyCmd {
  readonly t: 'Buy';
  readonly market: EntityId;
  readonly item: ItemId;
  readonly n: number;
}

export interface BankCmd {
  readonly t: 'Bank';
  readonly bank: EntityId;
  readonly amount: number;
  readonly direction: 'in' | 'out';
}

export interface GambleCmd {
  readonly t: 'Gamble';
  readonly machine: EntityId;
  readonly bet: number;
}

// ---------------------------------------------------------------------------
// Content
// ---------------------------------------------------------------------------

/**
 * One command for all 19 puzzles. The `input` array is interpreted only by that
 * puzzle's verifier — which is what makes a 20th puzzle a data entry rather
 * than a new command, a new handler and a new test file.
 */
export interface PuzzleInputCmd {
  readonly t: 'PuzzleInput';
  readonly puzzle: PuzzleId;
  readonly input: readonly number[];
}

export interface DonateCmd {
  readonly t: 'Donate';
  readonly bundle: BundleId;
  readonly slot: number;
}

export interface TalkCmd {
  readonly t: 'Talk';
  readonly npc: string;
  /** Index of the chosen dialogue option; null advances a linear node. */
  readonly choice: number | null;
}

export interface AcceptQuestCmd {
  readonly t: 'AcceptQuest';
  readonly quest: QuestId;
}

export interface TurnInQuestCmd {
  readonly t: 'TurnInQuest';
  readonly quest: QuestId;
}

export interface ActivateShrineCmd {
  readonly t: 'ActivateShrine';
  readonly shrine: EntityId;
}

export interface SummonBossCmd {
  readonly t: 'SummonBoss';
  readonly sigil: ItemId;
  readonly boss: BossId;
}

export interface EnterDungeonCmd {
  readonly t: 'EnterDungeon';
  readonly dungeon: DungeonId;
}

export interface ExitDungeonCmd {
  readonly t: 'ExitDungeon';
}

export interface EnterVoidCmd {
  readonly t: 'EnterVoid';
}

export interface StartVoidRoundCmd {
  readonly t: 'StartVoidRound';
}

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

/**
 * Both sides must confirm before the swap executes, and the host verifies both
 * inventories hold what was offered at the moment of execution — not at the
 * moment of offering. Player trading is a co-op feature the original lacked.
 */
export interface TradeCmd {
  readonly t: 'Trade';
  readonly action: 'open' | 'offer' | 'confirm' | 'cancel';
  readonly withPlayer: PlayerId;
  readonly items?: readonly { slot: number; n: number }[];
  readonly coins?: number;
}

export interface ChatCmd {
  readonly t: 'Chat';
  readonly text: string;
}

export interface SetPausedCmd {
  readonly t: 'SetPaused';
  readonly paused: boolean;
}

export interface SetProfileCmd {
  readonly t: 'SetProfile';
  readonly name: string;
  readonly avatar: number;
}

/** Host-only, and only in single-player or with consent. Kept for moderation. */
export interface KickCmd {
  readonly t: 'Kick';
  readonly player: PlayerId;
}

// ---------------------------------------------------------------------------
// The union
// ---------------------------------------------------------------------------

export type Command =
  | MoveCmd | DashCmd
  | HarvestCmd | FishCmd | DigCmd | PlantSeedCmd | HarvestCropCmd | PickUpCmd | InteractCmd
  | CraftCmd | CancelJobCmd | MoveItemCmd | DropItemCmd | UseItemCmd | EquipCmd | UnequipCmd
  | SetHotbarCmd | SortInventoryCmd | DepositCmd | WithdrawCmd
  | BuildCmd | DemolishCmd | ApplyNuclearCmd | CollectOutputCmd | BuyLandCmd | BuildBridgeCmd | LandfillCmd
  | AttackCmd | UseRodCmd | RespawnCmd
  | UnlockSkillCmd | ClaimFeatCmd | PrestigeCmd
  | SellCmd | BuyCmd | BankCmd | GambleCmd
  | PuzzleInputCmd | DonateCmd | TalkCmd | AcceptQuestCmd | TurnInQuestCmd
  | ActivateShrineCmd | SummonBossCmd | EnterDungeonCmd | ExitDungeonCmd | EnterVoidCmd | StartVoidRoundCmd
  | TradeCmd | ChatCmd | SetPausedCmd | SetProfileCmd | KickCmd;

export type CommandKind = Command['t'];

/**
 * A command tagged with who issued it. The host OVERWRITES `by` with the seat
 * the packet actually arrived from, rather than trusting the field — that
 * rewrite is what makes forging `{ by: someoneElse }` to farm XP impossible.
 */
export interface AuthoredCommand {
  readonly cmd: Command;
  readonly by: PlayerId;
  /** Tick the host applied it. Assigned by the host, ignored on receipt. */
  readonly at: Tick;
}

/**
 * Commands that only the authoritative peer may originate. Anything here
 * arriving from a client is dropped with `notPermitted`.
 */
export const HOST_ONLY_COMMANDS: readonly CommandKind[] = ['SetPaused', 'Kick'];

/**
 * Commands safe to predict locally before host confirmation.
 *
 * Restricted to movement and attack initiation on purpose: predicting anything
 * that grants an item produces a visible rollback ("you got 3 wood... no you
 * didn't"), which reads as a bug and is worse than a brief delay.
 */
export const PREDICTABLE_COMMANDS: readonly CommandKind[] = ['Move', 'Dash', 'Attack', 'UseRod'];

/** Commands sent every frame; coalesced rather than queued individually. */
export const HIGH_FREQUENCY_COMMANDS: readonly CommandKind[] = ['Move'];
