/**
 * Puzzle, quest, NPC and museum schemas. FROZEN after Wave 0.
 *
 * The hard problem this file solves is puzzle genericity. Nineteen
 * environmental puzzles — colour matching, number sequences, binary galaxies,
 * lights-out grids, bell orders, night-only obelisks, hidden chests, ice blocks,
 * riddle pedestals — look like nineteen bespoke minigames. Modelled as data over
 * six verifier kinds they are nineteen table entries, and a twentieth puzzle
 * costs one entry and zero code.
 */

import type { SpriteName } from '../../generated/assets.gen';
import type { I18nKey } from '../../core/types';
import type {
  ArchaeologyItemId,
  BiomeId,
  BundleId,
  DungeonId,
  EnemyId,
  ItemId,
  NpcId,
  PuzzleId,
  QuestId,
  StatCounterId,
  StructureId,
} from '../ids';
import type { Condition, Described, Reward } from './effects';

// ---------------------------------------------------------------------------
// Puzzles
// ---------------------------------------------------------------------------

/**
 * The six verifier kinds. Every puzzle in the game is one of these, or an `all`
 * composition of them.
 *
 * `PuzzleProgress.progress` in world state is an opaque `number[]` that only the
 * puzzle's own verifier interprets — which is exactly why one command
 * (`PuzzleInput`) and one system handle all nineteen.
 */
export type Verifier =
  /**
   * Inputs must arrive in a given order; a wrong input resets progress.
   * Dark Bells, Four Pillars, Coded Switches.
   */
  | { readonly v: 'sequence'; readonly order: readonly number[]; readonly resetOnWrong: boolean }
  /**
   * A set of toggles must end in an exact configuration, order-independent.
   * Rainbow Pond colour matching, the binary Galaxy puzzles.
   */
  | { readonly v: 'pattern'; readonly target: readonly number[] }
  /**
   * Toggling one cell also toggles its orthogonal neighbours; clear the grid.
   * Lights Out, Fire Galaxy.
   */
  | { readonly v: 'lightsOut'; readonly width: number; readonly height: number; readonly start: readonly number[] }
  /**
   * Specific items must be placed on specific pedestals.
   * Coloured Pedestals, Stone Princess (Cinderbloom).
   */
  | { readonly v: 'offering'; readonly slots: readonly { readonly at: number; readonly item: ItemId }[] }
  /**
   * A world condition must hold when the puzzle is triggered — rather than an
   * input sequence. Moon Sword Obelisk (hit at night), Frozen Chest (ice block
   * present), Eye Statue (struck by lightning).
   */
  | { readonly v: 'state'; readonly all: readonly Condition[] }
  /** Every sub-verifier must be satisfied. Multi-stage puzzles. */
  | { readonly v: 'all'; readonly of: readonly Verifier[] };

export interface PuzzleDef extends Described {
  readonly id: PuzzleId;
  readonly biome: BiomeId;
  readonly verifier: Verifier;
  /**
   * An in-game hint, shown after a few failed attempts or from the journal.
   *
   * Mandatory, not optional. Unhinted puzzles that had to be looked up online
   * were a specific documented frustration with the game this succeeds, so the
   * type makes omitting a hint impossible.
   */
  readonly hint: I18nKey;
  /** Failed attempts before the hint is offered. */
  readonly hintAfter: number;
  readonly rewards: readonly Reward[];
  /** Sprites for the interactive elements, indexed by input value. */
  readonly elementSprites: readonly SpriteName[];
  /** Gating, e.g. requires a dungeon cleared or an item held. */
  readonly requires?: readonly Condition[];
}

// ---------------------------------------------------------------------------
// Quests, NPCs, dialogue
// ---------------------------------------------------------------------------

/**
 * A quest objective.
 *
 * The union deliberately terminates in `stat`, which can target any
 * `StatCounterId`. Every counter the game already tracks therefore becomes a
 * valid objective with no new tracking code — a new quest is a data entry.
 */
export type Objective =
  | { readonly o: 'collect'; readonly item: ItemId; readonly n: number; readonly consume: boolean }
  | { readonly o: 'kill'; readonly enemy: EnemyId; readonly n: number }
  | { readonly o: 'build'; readonly structure: StructureId; readonly n: number }
  | { readonly o: 'reach'; readonly land: number }
  | { readonly o: 'solve'; readonly puzzle: PuzzleId }
  | { readonly o: 'clear'; readonly dungeon: DungeonId }
  | { readonly o: 'craft'; readonly recipe: string; readonly n: number }
  | { readonly o: 'talk'; readonly npc: NpcId }
  | { readonly o: 'stat'; readonly key: StatCounterId; readonly n: number };

export interface QuestDef extends Described {
  readonly id: QuestId;
  readonly npc: NpcId;
  readonly objectives: readonly Objective[];
  /** Reuses the shared reward union — one grant path, five callers. */
  readonly rewards: readonly Reward[];
  readonly prereq?: readonly Condition[];
  readonly dialogueStart: string;
  readonly dialogueActive: string;
  readonly dialogueDone: string;
}

export interface DialogueChoice {
  readonly text: I18nKey;
  /** null closes the conversation. */
  readonly goto: string | null;
  readonly requires?: readonly Condition[];
  /** Offering a quest from a dialogue branch. */
  readonly offers?: QuestId;
}

export interface DialogueNode {
  readonly id: string;
  readonly speaker: NpcId;
  readonly text: I18nKey;
  readonly portrait?: SpriteName;
  readonly choices?: readonly DialogueChoice[];
  /** Linear continuation when there are no choices. */
  readonly next?: string;
}

export interface NpcDef extends Described {
  readonly id: NpcId;
  readonly sprite: SpriteName;
  readonly biome: BiomeId;
  readonly quests: readonly QuestId[];
  /**
   * Only present during this part of the day, as a `timeOfDay` window.
   * The Secret Merchant is night-only, which is what makes finding them an
   * event rather than a chore.
   */
  readonly activeWindow?: readonly [number, number];
  /** Chance of appearing at all on a given day, for the rare merchant. */
  readonly appearChance?: number;
  readonly shop?: readonly { readonly item: ItemId; readonly price: number; readonly stock: number }[];
}

// ---------------------------------------------------------------------------
// Museum & archaeology
// ---------------------------------------------------------------------------

export interface BundleDef extends Described {
  readonly id: BundleId;
  readonly icon: SpriteName;
  /** The items this bundle wants, one per slot. */
  readonly slots: readonly ItemId[];
  readonly rewards: readonly Reward[];
}

/**
 * An archaeology find.
 *
 * The pity fields are the headline fix to the game this succeeds, whose
 * archaeology drop rates were below 0.01% and were widely called indefensible.
 * Here an item is GUARANTEED once `pityAt` qualifying attempts have been made,
 * with an optional ramp before that — and because it is pure arithmetic over a
 * per-player counter, it is Monte-Carlo testable rather than a hope.
 */
export interface ArchaeologyDef extends Described {
  readonly id: ArchaeologyItemId;
  readonly sprite: SpriteName;
  readonly source: 'dig' | 'fish';
  readonly biomes: readonly BiomeId[];
  /** Base per-attempt chance, 0..1. */
  readonly baseChance: number;
  /** Chance is multiplied by `1 + rampPerAttempt * attempts`. */
  readonly rampPerAttempt: number;
  /** Hard grant at this attempt count. Must be finite and reachable. */
  readonly pityAt: number;
  readonly value: number;
}

// ---------------------------------------------------------------------------
// Dungeons
// ---------------------------------------------------------------------------

export interface DungeonDef extends Described {
  readonly id: DungeonId;
  readonly biome: BiomeId;
  readonly boss: EnemyId | null;
  /** Rooms deep; the layout is generated from the per-dungeon seed. */
  readonly depth: number;
  readonly enemies: readonly EnemyId[];
  readonly tileset: string;
  readonly music: string;
  /** Granted once, on first clear. */
  readonly rewards: readonly Reward[];
  readonly puzzles: readonly PuzzleId[];
}

/** Shrine blessing table. */
export interface ShrineDef extends Described {
  readonly id: string;
  readonly biome: BiomeId;
  readonly sprite: SpriteName;
  readonly blessings: readonly { readonly rewards: readonly Reward[]; readonly weight: number }[];
  readonly baseCooldownTicks: number;
  /**
   * Cooldown grows by this factor per use but is capped.
   *
   * The cap is the point: unbounded scaling is what made shrines effectively
   * single-use in the original.
   */
  readonly cooldownGrowth: number;
  readonly cooldownCapTicks: number;
}
