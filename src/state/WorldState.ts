/**
 * Shared-authoritative world state. FROZEN after Wave 0.
 *
 * Everything in here is owned by the host and shared by every player: land
 * unlocks, structures, enemies, puzzles, museum progress, market stock, the
 * clock and the RNG. Individual progression (inventory, XP, skills, coins)
 * lives in `PlayerState` instead — that split IS the co-op design.
 *
 * Two hard rules, both enforced at compile time by `AssertJson`:
 *
 *  1. Plain JSON only. No Map, Set, Date, class instance, or Phaser GameObject.
 *     One serializer backs saves, host-migration snapshots, reconnect restore
 *     and JSON export; if state stops being JSON-safe all four break at once,
 *     and only at runtime.
 *  2. Records keyed by EntityId, not arrays. Arrays force O(n) lookup and make
 *     delta compression produce index-shift churn whenever an entity is
 *     removed from the middle.
 *
 * Phaser display objects for these entities live in a separate `ViewRegistry`
 * keyed by the same EntityId. State never points at a sprite.
 */

import type { AssertJson, EntityId, LandIndex, PlayerNum, Tick } from '../core/types';
import type { RngState } from '../core/Rng';
import type {
  BiomeId,
  BossId,
  BundleId,
  DungeonId,
  EnemyId,
  ItemId,
  NodeId,
  PuzzleId,
  StructureId,
  WeatherId,
} from '../data/ids';

// ---------------------------------------------------------------------------
// Entities
// ---------------------------------------------------------------------------

/** A harvestable thing standing in the world. */
export interface ResourceNodeEntity {
  readonly id: EntityId;
  node: NodeId;
  tx: number;
  ty: number;
  land: LandIndex;
  /** Hits remaining before depletion. 0 = depleted and awaiting respawn. */
  hp: number;
  /** Tick at which a depleted node becomes harvestable again. */
  respawnAt: Tick;
}

export interface StructureEntity {
  readonly id: EntityId;
  def: StructureId;
  tx: number;
  ty: number;
  land: LandIndex;
  /** Seat that placed it. Structures are shared, but attribution drives feats. */
  builtBy: PlayerNum;
  /**
   * Automation/production progress in ticks. Structures tick on a staggered
   * schedule (id hashed into buckets) rather than all at once, because 33
   * structure types across 49 lands is a genuine performance cliff.
   */
  progress: number;
  /** Output waiting to be collected, or auto-deposited if a Vault is linked. */
  buffer: Partial<Record<ItemId, number>>;
  /** Active smelt/craft job, for stations that queue work. */
  job: StructureJob | null;
  /** Nuclear Machinery applied — doubles production. */
  nuclear: boolean;
  /** Cached AoE contribution, recomputed when neighbours change. */
  auraDirty: boolean;
}

export interface StructureJob {
  recipe: string;
  remaining: number;
  count: number;
  /** Seat credited with the XP on completion, so XP can't be farmed by proxy. */
  owner: PlayerNum;
}

export interface EnemyEntity {
  readonly id: EntityId;
  def: EnemyId;
  x: number;
  y: number;
  vx: number;
  vy: number;
  hp: number;
  land: LandIndex;
  /** Current AI state; the AI profile in data decides what the states mean. */
  ai: 'idle' | 'wander' | 'chase' | 'attack' | 'flee' | 'stunned';
  /** Entity being chased, if any. */
  target: EntityId | null;
  /** Tick the enemy may next attack. */
  nextAttackAt: Tick;
  /** Boss phase index; regular enemies stay at 0. */
  phase: number;
  /** Set for wave-survival spawns so they can be culled between rounds. */
  fromWave: number;
}

/** A dropped item awaiting pickup. Pooled aggressively on the view side. */
export interface DropEntity {
  readonly id: EntityId;
  item: ItemId;
  n: number;
  x: number;
  y: number;
  /** Ticks until it despawns, so an unvisited land can't accumulate forever. */
  expiresAt: Tick;
}

export interface ProjectileEntity {
  readonly id: EntityId;
  x: number;
  y: number;
  vx: number;
  vy: number;
  damage: number;
  element: string;
  /** Seat credited with the kill. */
  owner: PlayerNum;
  /** true when fired by an enemy or a hostile trap. */
  hostile: boolean;
  expiresAt: Tick;
}

/** A tilled plot with a growing crop. Separate from structures: high churn. */
export interface CropEntity {
  readonly id: EntityId;
  seed: ItemId;
  tx: number;
  ty: number;
  land: LandIndex;
  /** 0..1. Advanced by TimeSystem, accelerated by an adjacent Sprinkler. */
  growth: number;
  watered: boolean;
}

// ---------------------------------------------------------------------------
// Sub-state
// ---------------------------------------------------------------------------

export interface LandState {
  biome: BiomeId;
  owned: boolean;
  /** Water tiles converted by Landfill, as local tile indices within the land. */
  filled: number[];
  /** Tile indices bridged, so bridges survive a save without being structures. */
  bridged: number[];
}

export interface PuzzleProgress {
  solved: boolean;
  /**
   * Opaque per-puzzle scratch state, interpreted only by that puzzle's
   * verifier. Kept as a number array rather than a bespoke shape per puzzle
   * because all 19 puzzles share one verifier engine and one schema — a 20th
   * puzzle must cost exactly one data entry and zero code.
   */
  progress: number[];
  /** Rewards already granted, so re-solving cannot double-dip. */
  claimed: boolean;
}

export interface MarketState {
  /** Stock per item; restocks over time (faster than the game we improve on). */
  stock: Partial<Record<ItemId, number>>;
  restockAt: Tick;
}

export interface ShrineState {
  /**
   * Uses so far. Cooldown grows with use but is soft-capped, fixing the
   * original's cost curve running away to absurdity.
   */
  uses: number;
  readyAt: Tick;
}

export interface VoidState {
  active: boolean;
  round: number;
  /** Tick the current round ends. */
  roundEndsAt: Tick;
  /** Highest round ever cleared; gates prestige eligibility. */
  bestRound: number;
  enemiesRemaining: number;
}

export interface DungeonState {
  cleared: boolean;
  /** Seed for this dungeon's layout, derived from the world seed once. */
  seed: number;
  bossDefeated: boolean;
}

// ---------------------------------------------------------------------------
// WorldState
// ---------------------------------------------------------------------------

export interface WorldState {
  /** Schema version, for save migration. Bumped by the integrator only. */
  version: number;
  /** Hashed from the room code. All terrain derives from this, never synced. */
  seed: number;
  /** Authoritative simulation tick. The only clock the simulation may read. */
  tick: Tick;
  /** Advanced only by the host; drives all randomness in the shared world. */
  rng: RngState;

  /** 49 entries, row-major over the 7x7 grid. */
  lands: LandState[];

  resources: Record<string, ResourceNodeEntity>;
  structures: Record<string, StructureEntity>;
  enemies: Record<string, EnemyEntity>;
  drops: Record<string, DropEntity>;
  projectiles: Record<string, ProjectileEntity>;
  crops: Record<string, CropEntity>;

  puzzles: Record<PuzzleId, PuzzleProgress>;
  dungeons: Record<DungeonId, DungeonState>;
  /** Donated item counts per bundle slot. */
  museum: Record<BundleId, ItemId[]>;
  /** Bundles whose reward has been granted. */
  museumClaimed: BundleId[];
  shrines: Record<string, ShrineState>;
  market: MarketState;
  void: VoidState;

  /** 0..1 through the day. 0 = dawn. Drives lighting and NPC schedules. */
  timeOfDay: number;
  dayCount: number;
  weather: WeatherId;
  weatherUntil: Tick;

  /** Bosses summoned by sigil this session, so a sigil can't be double-spent. */
  summonedBosses: BossId[];

  /**
   * Per-seat entity counter, so ids stay collision-free even if two peers mint
   * entities during a network partition.
   */
  entityCounters: Record<string, number>;

  /** Host-controlled pause. In single-player any open modal sets this. */
  paused: boolean;
}

/** Compile-time proof the world can be snapshotted. Do not remove. */
export type _WorldStateIsJson = AssertJson<WorldState>;
