/**
 * The notification vocabulary. FROZEN after Wave 0.
 *
 * Events flow the opposite way to Commands: systems emit, and the view, audio,
 * UI, quest, feat and achievement layers listen. That direction is what keeps
 * the simulation headless — `HarvestSystem` emits `NodeBroken` and has no idea
 * whether anything renders a particle, plays a sound, or ticks a quest counter.
 *
 * Two consequences worth stating, because they are the reason for the design:
 *  - Quests and feats subscribe to events and need no per-feature tracking code,
 *    so a new objective is a data entry.
 *  - The audio layer is a single table mapping event kind -> sound key.
 */

import type { Dir, EntityId, LandIndex, PlayerId, Tick, Vec2 } from './types';
import type { RejectReason } from './types';
import type { CommandKind } from './Commands';
import type {
  BossId,
  BundleId,
  DungeonId,
  EnemyId,
  ItemId,
  PuzzleId,
  QuestId,
  SkillId,
  StructureId,
  WeatherId,
} from '../data/ids';

export type GameEvent =
  // --- gathering -----------------------------------------------------------
  | { readonly e: 'NodeHit'; readonly node: EntityId; readonly by: PlayerId; readonly at: Vec2; readonly hpLeft: number }
  | { readonly e: 'NodeBroken'; readonly node: EntityId; readonly by: PlayerId; readonly at: Vec2 }
  | { readonly e: 'NodeRespawned'; readonly node: EntityId }
  | { readonly e: 'ItemGained'; readonly by: PlayerId; readonly item: ItemId; readonly n: number; readonly at?: Vec2 }
  | { readonly e: 'ItemLost'; readonly by: PlayerId; readonly item: ItemId; readonly n: number }
  | { readonly e: 'FishCaught'; readonly by: PlayerId; readonly item: ItemId }
  | { readonly e: 'CropHarvested'; readonly by: PlayerId; readonly crop: EntityId }
  | { readonly e: 'ArchaeologyFound'; readonly by: PlayerId; readonly item: ItemId; readonly viaPity: boolean }

  // --- crafting & building -------------------------------------------------
  | { readonly e: 'Crafted'; readonly by: PlayerId; readonly recipe: string; readonly count: number }
  | { readonly e: 'JobQueued'; readonly station: EntityId; readonly recipe: string; readonly count: number }
  | { readonly e: 'JobCompleted'; readonly station: EntityId; readonly recipe: string }
  | { readonly e: 'StructureBuilt'; readonly structure: EntityId; readonly def: StructureId; readonly by: PlayerId }
  | { readonly e: 'StructureDemolished'; readonly structure: EntityId; readonly def: StructureId }
  | { readonly e: 'StructureProduced'; readonly structure: EntityId; readonly item: ItemId; readonly n: number }
  | { readonly e: 'NuclearApplied'; readonly structure: EntityId }
  | { readonly e: 'LandBought'; readonly land: LandIndex; readonly by: PlayerId; readonly cost: number }

  // --- combat --------------------------------------------------------------
  | { readonly e: 'Attacked'; readonly by: PlayerId; readonly facing: Dir; readonly at: Vec2 }
  | { readonly e: 'EnemyDamaged'; readonly enemy: EntityId; readonly amount: number; readonly by: PlayerId; readonly crit: boolean; readonly at: Vec2 }
  | { readonly e: 'EnemyKilled'; readonly enemy: EntityId; readonly def: EnemyId; readonly by: PlayerId; readonly at: Vec2 }
  | { readonly e: 'BossPhaseChanged'; readonly enemy: EntityId; readonly phase: number }
  | { readonly e: 'BossSummoned'; readonly boss: BossId; readonly by: PlayerId }
  | { readonly e: 'PlayerDamaged'; readonly player: PlayerId; readonly amount: number; readonly at: Vec2 }
  | { readonly e: 'PlayerHealed'; readonly player: PlayerId; readonly amount: number }
  | { readonly e: 'PlayerDied'; readonly player: PlayerId; readonly at: Vec2; readonly itemsLost: number }
  | { readonly e: 'PlayerRespawned'; readonly player: PlayerId }
  | { readonly e: 'ProjectileFired'; readonly projectile: EntityId; readonly at: Vec2 }
  | { readonly e: 'ProjectileHit'; readonly projectile: EntityId; readonly at: Vec2 }

  // --- progression ---------------------------------------------------------
  | { readonly e: 'XpGained'; readonly player: PlayerId; readonly amount: number }
  | { readonly e: 'LevelUp'; readonly player: PlayerId; readonly level: number }
  | { readonly e: 'SkillUnlocked'; readonly player: PlayerId; readonly skill: SkillId }
  | { readonly e: 'RecipeUnlocked'; readonly player: PlayerId; readonly recipe: string }
  | { readonly e: 'FeatEarned'; readonly player: PlayerId; readonly feat: string }
  | { readonly e: 'Prestiged'; readonly player: PlayerId; readonly level: number }
  | { readonly e: 'EnergySpent'; readonly player: PlayerId; readonly amount: number }
  | { readonly e: 'MaxHealthRaised'; readonly player: PlayerId; readonly to: number }

  // --- economy -------------------------------------------------------------
  | { readonly e: 'Sold'; readonly by: PlayerId; readonly item: ItemId; readonly n: number; readonly coins: number }
  | { readonly e: 'Bought'; readonly by: PlayerId; readonly item: ItemId; readonly n: number; readonly coins: number }
  | { readonly e: 'CoinsChanged'; readonly player: PlayerId; readonly delta: number }
  | { readonly e: 'InterestPaid'; readonly player: PlayerId; readonly amount: number }
  | { readonly e: 'GambleResolved'; readonly player: PlayerId; readonly bet: number; readonly won: number }
  | { readonly e: 'MarketRestocked'; readonly market: EntityId }

  // --- content -------------------------------------------------------------
  | { readonly e: 'PuzzleProgressed'; readonly puzzle: PuzzleId; readonly stage: number }
  | { readonly e: 'PuzzleFailed'; readonly puzzle: PuzzleId }
  | { readonly e: 'PuzzleSolved'; readonly puzzle: PuzzleId; readonly by: PlayerId }
  | { readonly e: 'ItemDonated'; readonly bundle: BundleId; readonly item: ItemId; readonly by: PlayerId }
  | { readonly e: 'BundleCompleted'; readonly bundle: BundleId }
  | { readonly e: 'QuestAccepted'; readonly quest: QuestId; readonly by: PlayerId }
  | { readonly e: 'QuestObjectiveProgressed'; readonly quest: QuestId; readonly index: number; readonly by: PlayerId }
  | { readonly e: 'QuestCompleted'; readonly quest: QuestId; readonly by: PlayerId }
  | { readonly e: 'DialogueOpened'; readonly npc: string; readonly node: string }
  | { readonly e: 'DialogueClosed'; readonly npc: string }
  | { readonly e: 'ShrineActivated'; readonly shrine: EntityId; readonly by: PlayerId }
  | { readonly e: 'DungeonEntered'; readonly dungeon: DungeonId; readonly by: PlayerId }
  | { readonly e: 'DungeonCleared'; readonly dungeon: DungeonId }
  | { readonly e: 'VoidRoundStarted'; readonly round: number }
  | { readonly e: 'VoidRoundCleared'; readonly round: number }

  // --- world ---------------------------------------------------------------
  | { readonly e: 'DayBroke'; readonly day: number }
  | { readonly e: 'NightFell'; readonly day: number }
  | { readonly e: 'WeatherChanged'; readonly weather: WeatherId }
  | { readonly e: 'BuffApplied'; readonly player: PlayerId; readonly tag: string; readonly ticks: number }
  | { readonly e: 'BuffExpired'; readonly player: PlayerId; readonly tag: string }

  // --- session -------------------------------------------------------------
  | { readonly e: 'PlayerJoined'; readonly player: PlayerId; readonly name: string }
  | { readonly e: 'PlayerLeft'; readonly player: PlayerId; readonly willReconnect: boolean }
  | { readonly e: 'PlayerReconnected'; readonly player: PlayerId }
  | { readonly e: 'HostChanged'; readonly to: PlayerId; readonly epoch: number }
  | { readonly e: 'ChatPosted'; readonly from: PlayerId; readonly text: string }
  | { readonly e: 'TradeOpened'; readonly a: PlayerId; readonly b: PlayerId }
  | { readonly e: 'TradeUpdated'; readonly a: PlayerId; readonly b: PlayerId }
  | { readonly e: 'TradeCompleted'; readonly a: PlayerId; readonly b: PlayerId }
  | { readonly e: 'TradeCancelled'; readonly a: PlayerId; readonly b: PlayerId; readonly reason: RejectReason }
  | { readonly e: 'Paused'; readonly paused: boolean; readonly by: PlayerId }
  | { readonly e: 'Saved'; readonly at: Tick }
  | { readonly e: 'SaveFailed'; readonly reason: string }

  /**
   * A command the host refused. Delivered back to the issuing peer only, so the
   * UI can explain the failure in that player's own words rather than silently
   * doing nothing — silent no-ops are indistinguishable from bugs.
   */
  | { readonly e: 'Rejected'; readonly player: PlayerId; readonly command: CommandKind; readonly reason: RejectReason };

export type GameEventKind = GameEvent['e'];

/** Narrow a GameEvent to one variant. Saves a cast at every listener. */
export type EventOf<K extends GameEventKind> = Extract<GameEvent, { e: K }>;
