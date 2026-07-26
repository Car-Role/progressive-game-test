/**
 * Gathering: nodes, fishing, digging, crops and ground pickup.
 *
 * Handles: Harvest, Fish, Dig, PlantSeed, HarvestCrop, PickUp.
 * Emits:   NodeHit, NodeBroken, NodeRespawned, ItemGained, ItemLost,
 *          FishCaught, CropHarvested, ArchaeologyFound, XpGained, EnergySpent.
 * Mutates: world.{resources,drops,crops,entityCounters},
 *          players.<id>.{inventory,energy,xp,stats,archaeologyAttempts}
 *
 * THE ARCHAEOLOGY PITY GUARANTEE LIVES HERE, and it is the headline fix of this
 * build. The game this one succeeds shipped archaeology finds at rates below
 * 0.01% with no feedback that a failed dig had improved anything — a design that
 * was widely and correctly called indefensible. Here every qualifying cast or
 * dig increments a per-item counter, the chance ramps with it, and at
 * `attempts >= pityAt` the item is GRANTED. The counter resets on a find, so
 * `archaeologyAttempts[item]` reads as "attempts since the last one" and the
 * guarantee is a bound on a streak rather than a one-off.
 *
 * Two rules the whole file obeys:
 *
 *  - **Nothing vanishes.** Drops that do not fit in the inventory become a
 *    `DropEntity` on the ground. A gather that silently deletes loot is
 *    indistinguishable from a bug, and worse, it is invisible.
 *  - **Records are iterated in sorted key order** wherever the order can affect
 *    the outcome. `Object.values` is insertion order, and two peers can insert
 *    differently; picking a dig site or a respawn by insertion order is a silent
 *    desync waiting for a save/load.
 */

import type {
  Command,
  CommandKind,
  DigCmd,
  FishCmd,
  HarvestCmd,
  HarvestCropCmd,
  PickUpCmd,
  PlantSeedCmd,
} from '../core/Commands';
import { Err, Ok, asTick, makeEntityId } from '../core/types';
import type { EntityId, PlayerId, PlayerNum, Result, Tick } from '../core/types';
import type { System, SystemCtx } from '../core/System';
import type { GameState } from '../state/GameState';
import type { PlayerState } from '../state/PlayerState';
import type { CropEntity, ResourceNodeEntity } from '../state/WorldState';
import { BALANCE } from '../data/balance';
import { NODES } from '../data/nodes';
import { ARCHAEOLOGY, archaeologyChance } from '../data/museum';
import { TOOLS } from '../data/tools';
import { TILE_SIZE } from '../data/ids/world';
import type { ArchaeologyItemId, BiomeId, ItemId, SeedId, StatCounterId } from '../data/ids';
import type { ArchaeologyDef } from '../data/schema/content';
import type { EvalContext, StatBlock } from '../data/schema/effects';
import type { ResourceNodeDef } from '../data/schema/items';
import { effectiveStats } from './effects/aggregate';
import { evalCondition } from './effects/conditions';
import { addItem, addManyItems, removeItem, type ItemStack } from './inventory/ops';
import { rollDrops } from './harvest/dropRoll';

/** Seeds, as a checked list: `PlantSeed` must refuse anything that is not one. */
const SEEDS = ['beet_seed', 'wheat_seed', 'cotton_seed', 'pumpkin_seed', 'nightshade_seed'] as const satisfies
  readonly SeedId[];
const SEED_SET: ReadonlySet<string> = new Set<string>(SEEDS);

/**
 * What a seed grows into.
 *
 * Typed `Record<SeedId, ItemId>` so a new seed without a crop is a compile
 * error, then read through a widened alias because the stored `CropEntity.seed`
 * is an `ItemId` — a save could hold anything, and casting it to `SeedId` to
 * satisfy the index would be asserting away exactly the check we want.
 */
const CROP_OF: Record<SeedId, ItemId> = {
  beet_seed: 'beet',
  wheat_seed: 'wheat',
  cotton_seed: 'cotton',
  pumpkin_seed: 'pumpkin',
  nightshade_seed: 'nightshade',
};
const CROP_TABLE = CROP_OF as Record<string, ItemId | undefined>;

/** Tool and weapon defs, keyed loosely: `gear` can hold any `ItemId`. */
type GearDef = (typeof TOOLS)[keyof typeof TOOLS];
const TOOL_TABLE = TOOLS as Record<string, GearDef | undefined>;

/** Fish items, so a haul can raise `fishCaught` and emit `FishCaught`. */
const FISH_ITEMS: ReadonlySet<string> = new Set(['fish', 'squid', 'jellyfish']);

/** XP for pulling a mature crop. Small: the value is in the crop, not the act. */
const CROP_XP = 4;
/** Base units per harvested crop, before `cropYield` and `gatherYield`. */
const CROP_BASE_YIELD = 2;

const ARCHAEOLOGY_IDS: readonly ArchaeologyItemId[] = (Object.keys(ARCHAEOLOGY) as ArchaeologyItemId[])
  .slice()
  .sort();

const clamp01 = (n: number): number => (n < 0 ? 0 : n > 1 ? 1 : n);

export function createHarvestSystem(ctx: SystemCtx): System {
  const handles: readonly CommandKind[] = ['Harvest', 'Fish', 'Dig', 'PlantSeed', 'HarvestCrop', 'PickUp'];

  // -------------------------------------------------------------------------
  // Small shared helpers
  // -------------------------------------------------------------------------

  /**
   * Mint a namespaced entity id.
   *
   * The counter is per seat, so two peers minting during a partition cannot
   * collide — which is the entire reason `EntityId` carries a seat prefix.
   */
  function mint(s: GameState, num: PlayerNum): EntityId {
    const key = String(num);
    const next = (s.world.entityCounters[key] ?? 0) + 1;
    s.world.entityCounters[key] = next;
    return makeEntityId(num, next);
  }

  function biomeOf(s: GameState, land: number): BiomeId | undefined {
    return s.world.lands[land]?.biome;
  }

  function statsFor(playerId: PlayerId, evalCtx: EvalContext): StatBlock {
    return effectiveStats(ctx.store.state, playerId, evalCtx);
  }

  /** Tile-space centre of a node, in world pixels, accounting for footprint. */
  function centreOf(node: ResourceNodeEntity, def: ResourceNodeDef): { x: number; y: number } {
    return { x: (node.tx + def.size[0] / 2) * TILE_SIZE, y: (node.ty + def.size[1] / 2) * TILE_SIZE };
  }

  function withinRange(p: PlayerState, x: number, y: number, range: number): boolean {
    const dx = p.x - x;
    const dy = p.y - y;
    return dx * dx + dy * dy <= range * range;
  }

  /**
   * Put items in the bag; anything that will not fit lands on the ground.
   *
   * Called inside an open transaction. The overflow path is not an edge case to
   * be tolerated — it is the contract: a full inventory must never be a reason
   * loot disappears.
   */
  function grant(s: GameState, p: PlayerState, stacks: readonly ItemStack[], at: { x: number; y: number }): void {
    if (stacks.length === 0) return;
    const result = addManyItems(p.inventory, stacks);
    p.inventory = result.inv;

    const gained = new Map<string, number>();
    for (const st of stacks) gained.set(st.item, (gained.get(st.item) ?? 0) + st.n);
    for (const over of result.overflow) {
      gained.set(over.item, (gained.get(over.item) ?? 0) - over.n);
      spill(s, p, over, at);
    }

    for (const item of [...gained.keys()].sort()) {
      const n = gained.get(item) ?? 0;
      if (n > 0) ctx.bus.emit({ e: 'ItemGained', by: p.id, item: item as ItemId, n, at });
    }
  }

  function spill(s: GameState, p: PlayerState, stack: ItemStack, at: { x: number; y: number }): void {
    const id = mint(s, p.num);
    s.world.drops[id] = {
      id,
      item: stack.item,
      n: stack.n,
      x: at.x,
      y: at.y,
      expiresAt: asTick(s.world.tick + BALANCE.world.dropLifetimeTicks),
    };
  }

  /**
   * Credit XP.
   *
   * The number lands in `player.xp` and `XpGained` announces it; deciding
   * whether that crosses a level threshold is ProgressionSystem's job, which is
   * why nothing here touches `level` or `skillPoints`.
   */
  function awardXp(p: PlayerState, base: number, stats: StatBlock): void {
    const amount = Math.max(0, Math.round(base * Math.max(0, stats.xpGain)));
    if (amount === 0) return;
    p.xp += amount;
    ctx.bus.emit({ e: 'XpGained', player: p.id, amount });
  }

  function bump(p: PlayerState, counter: StatCounterId, by = 1): void {
    p.stats[counter] += by;
  }

  // -------------------------------------------------------------------------
  // Node gathering — the shared spine of Harvest, Fish and Dig
  // -------------------------------------------------------------------------

  /**
   * Which stat counter a node feeds.
   *
   * `nodesHarvested` is always incremented because it reads as a total, and the
   * tool-specific counter is incremented as well. A quest that asks for "20
   * rocks" and a feat that asks for "500 nodes" then both work off data with no
   * per-node bookkeeping.
   */
  function specificCounter(def: ResourceNodeDef): StatCounterId | null {
    switch (def.tool) {
      case 'axe':
        return 'treesChopped';
      case 'pickaxe':
        return 'rocksMined';
      case 'shovel':
      case 'fishing_rod':
      case 'hands':
        // Digs and casts are counted per command in `Fish`/`Dig`, because an
        // attempt is what the pity model counts — not a depleted spot.
        return null;
    }
  }

  interface ToolCheck {
    /** Effective hit strength, at least 1. */
    readonly power: number;
    readonly rejected: 'toolTierTooLow' | null;
  }

  /**
   * Resolve the tool a node requires.
   *
   * `tool: 'hands'` genuinely means no tool, so the tier gate is skipped
   * entirely for those nodes — the alternative would make the tier-5 Void Rose
   * unharvestable, since there is no hand-tool chain to out-tier it.
   */
  function checkTool(p: PlayerState, def: ResourceNodeDef, stats: StatBlock): ToolCheck {
    const bonus = Math.max(0, Math.floor(stats.toolPower));
    if (def.tool === 'hands') return { power: Math.max(1, 1 + bonus), rejected: null };

    const held = p.gear[def.tool];
    if (held === undefined) return { power: 0, rejected: 'toolTierTooLow' };
    const toolDef = TOOL_TABLE[held];
    // A tool sitting in a slot whose chain it does not belong to cannot harvest
    // with it. Reachable through a hand-edited save or a malicious peer.
    if (toolDef === undefined || toolDef.chain !== def.tool) return { power: 0, rejected: 'toolTierTooLow' };
    if (toolDef.power < def.tier) return { power: 0, rejected: 'toolTierTooLow' };
    return { power: Math.max(1, toolDef.power + bonus), rejected: null };
  }

  /** Everything a validated gather needs, resolved once. */
  interface Prepared {
    readonly player: PlayerState;
    readonly node: ResourceNodeEntity;
    readonly def: ResourceNodeDef;
    readonly stats: StatBlock;
    readonly power: number;
    readonly energy: number;
    readonly at: { x: number; y: number };
  }

  function prepare(node: ResourceNodeEntity | undefined, by: string): Result<Prepared> {
    const s = ctx.store.state;
    const p = s.players[by];
    if (p === undefined) return Err('notFound');
    if (p.health <= 0) return Err('wrongState');
    if (node === undefined) return Err('notFound');

    const def = NODES[node.node];
    if (node.hp <= 0) return Err('alreadyDepleted');

    const at = centreOf(node, def);
    if (!withinRange(p, at.x, at.y, BALANCE.player.interactRange)) return Err('outOfRange');

    const biome = biomeOf(s, p.land);
    const stats = statsFor(p.id, biome === undefined ? { node: def.id } : { node: def.id, biome });

    const tool = checkTool(p, def, stats);
    if (tool.rejected !== null) return Err(tool.rejected);

    const energy = Math.max(0, def.energy * Math.max(0, stats.gatherEnergyCost));
    if (p.energy < energy) return Err('insufficientEnergy');

    return Ok({ player: p, node, def, stats, power: tool.power, energy, at });
  }

  /**
   * Apply one hit: spend energy, reduce hp, and resolve the break if it lands.
   *
   * Called inside a transaction so a hit that breaks a node, rolls drops, spills
   * overflow and awards XP is one version bump — otherwise the UI would observe
   * a node with no hp that has not yet dropped anything.
   */
  function applyHit(s: GameState, prep: Prepared): void {
    const { player: p, node, def, stats } = prep;

    p.energy = Math.max(0, p.energy - prep.energy);
    if (prep.energy > 0) ctx.bus.emit({ e: 'EnergySpent', player: p.id, amount: prep.energy });

    node.hp = Math.max(0, node.hp - prep.power);
    ctx.bus.emit({ e: 'NodeHit', node: node.id, by: p.id, at: prep.at, hpLeft: node.hp });
    if (node.hp > 0) return;

    node.respawnAt = asTick(s.world.tick + Math.max(1, def.respawnTicks));
    ctx.bus.emit({ e: 'NodeBroken', node: node.id, by: p.id, at: prep.at });

    const drops = rollDrops(def, stats, ctx.rng(), (c) => evalCondition(s, p.id, c));
    grant(s, p, drops, prep.at);
    for (const st of drops) {
      if (FISH_ITEMS.has(st.item)) ctx.bus.emit({ e: 'FishCaught', by: p.id, item: st.item });
    }

    awardXp(p, def.xp, stats);
    bump(p, 'nodesHarvested');
    const specific = specificCounter(def);
    if (specific !== null) bump(p, specific);
  }

  // -------------------------------------------------------------------------
  // Archaeology
  // -------------------------------------------------------------------------

  /**
   * Candidate finds for one source, in sorted id order.
   *
   * Sorted rather than declaration order because the order fixes the sequence of
   * RNG draws, and `Object.keys` order on a record is not something two peers
   * should have to agree about by convention.
   */
  function candidates(source: ArchaeologyDef['source'], biome: BiomeId | undefined): readonly ArchaeologyDef[] {
    const out: ArchaeologyDef[] = [];
    for (const id of ARCHAEOLOGY_IDS) {
      const def = ARCHAEOLOGY[id];
      if (def.source !== source) continue;
      if (biome !== undefined && def.biomes.length > 0 && !def.biomes.includes(biome)) continue;
      out.push(def);
    }
    return out;
  }

  /**
   * One archaeology attempt per command, per candidate item.
   *
   * Exactly one float is drawn per candidate whether or not pity fires, so the
   * shared stream advances identically on a peer that reaches the guarantee and
   * one that does not.
   */
  function rollArchaeology(
    s: GameState,
    p: PlayerState,
    source: ArchaeologyDef['source'],
    stats: StatBlock,
    at: { x: number; y: number },
  ): void {
    const rng = ctx.rng();
    const bonus = Math.max(0, stats.archaeologyChance);

    for (const def of candidates(source, biomeOf(s, p.land))) {
      const attempt = p.archaeologyAttempts[def.id] ?? 0;
      const viaPity = attempt >= def.pityAt;
      const chance = viaPity ? 1 : clamp01(archaeologyChance(def, attempt) + bonus);
      const roll = rng.float();

      if (!viaPity && roll >= chance) {
        p.archaeologyAttempts[def.id] = attempt + 1;
        continue;
      }

      // A find resets the streak, so the counter always means "attempts since
      // the last find" and the pity ceiling bounds a streak rather than a
      // lifetime.
      p.archaeologyAttempts[def.id] = 0;
      grant(s, p, [{ item: def.id, n: 1 }], at);
      ctx.bus.emit({ e: 'ArchaeologyFound', by: p.id, item: def.id, viaPity });
    }
  }

  // -------------------------------------------------------------------------
  // Commands
  // -------------------------------------------------------------------------

  function handleHarvest(cmd: HarvestCmd, by: string): Result {
    const prep = prepare(ctx.store.state.world.resources[cmd.node], by);
    if (!prep.ok) return prep;
    ctx.store.txn('harvest', (s) => {
      applyHit(s, prep.value);
    });
    return Ok(undefined);
  }

  function handleFish(cmd: FishCmd, by: string): Result {
    const node = ctx.store.state.world.resources[cmd.spot];
    if (node !== undefined && node.node !== 'fishing_spot') return Err('wrongState');
    const prep = prepare(node, by);
    if (!prep.ok) return prep;
    ctx.store.txn('fish', (s) => {
      const v = prep.value;
      applyHit(s, v);
      // One cast is one attempt, whether or not it depleted the spot. Counting
      // depletions instead would make the pity ceiling depend on spot hp.
      bump(v.player, 'fishCaught');
      rollArchaeology(s, v.player, 'fish', v.stats, v.at);
    });
    return Ok(undefined);
  }

  /**
   * Dig addresses a tile rather than an entity, because the player clicks
   * ground. The tile is resolved to a `dig_spot` in sorted id order so that two
   * spots stacked on one tile — possible via a Miner Scroll — resolve the same
   * way everywhere.
   */
  function handleDig(cmd: DigCmd, by: string): Result {
    if (!Number.isInteger(cmd.tx) || !Number.isInteger(cmd.ty)) return Err('malformed');
    const s = ctx.store.state;
    let found: ResourceNodeEntity | undefined;
    for (const id of Object.keys(s.world.resources).sort()) {
      const node = s.world.resources[id];
      if (node === undefined || node.node !== 'dig_spot') continue;
      if (node.tx !== cmd.tx || node.ty !== cmd.ty) continue;
      found = node;
      break;
    }
    const prep = prepare(found, by);
    if (!prep.ok) return prep;
    ctx.store.txn('dig', (st) => {
      const v = prep.value;
      applyHit(st, v);
      bump(v.player, 'digsPerformed');
      rollArchaeology(st, v.player, 'dig', v.stats, v.at);
    });
    return Ok(undefined);
  }

  function handlePlantSeed(cmd: PlantSeedCmd, by: string): Result {
    const s = ctx.store.state;
    const p = s.players[by];
    if (p === undefined) return Err('notFound');
    if (p.health <= 0) return Err('wrongState');
    if (!Number.isInteger(cmd.tx) || !Number.isInteger(cmd.ty)) return Err('malformed');
    if (!SEED_SET.has(cmd.seed)) return Err('malformed');

    const at = { x: (cmd.tx + 0.5) * TILE_SIZE, y: (cmd.ty + 0.5) * TILE_SIZE };
    if (!withinRange(p, at.x, at.y, BALANCE.player.interactRange)) return Err('outOfRange');

    for (const id of Object.keys(s.world.crops).sort()) {
      const crop = s.world.crops[id];
      if (crop !== undefined && crop.tx === cmd.tx && crop.ty === cmd.ty) return Err('occupied');
    }

    const taken = removeItem(p.inventory, cmd.seed, 1);
    if (taken.removed < 1) return Err('insufficientItems');

    ctx.store.txn('plantSeed', (st) => {
      p.inventory = taken.inv;
      ctx.bus.emit({ e: 'ItemLost', by: p.id, item: cmd.seed, n: 1 });
      const id = mint(st, p.num);
      const crop: CropEntity = {
        id,
        seed: cmd.seed,
        tx: cmd.tx,
        ty: cmd.ty,
        land: p.land,
        // Growth is TimeSystem's to advance; planting only creates the plot.
        growth: 0,
        watered: false,
      };
      st.world.crops[id] = crop;
    });
    return Ok(undefined);
  }

  function handleHarvestCrop(cmd: HarvestCropCmd, by: string): Result {
    const s = ctx.store.state;
    const p = s.players[by];
    if (p === undefined) return Err('notFound');
    const crop = s.world.crops[cmd.crop];
    if (crop === undefined) return Err('notFound');
    if (crop.growth < 1) return Err('wrongState');

    const at = { x: (crop.tx + 0.5) * TILE_SIZE, y: (crop.ty + 0.5) * TILE_SIZE };
    if (!withinRange(p, at.x, at.y, BALANCE.player.interactRange)) return Err('outOfRange');

    const item = CROP_TABLE[crop.seed];
    if (item === undefined) return Err('malformed');

    const biome = biomeOf(s, p.land);
    const stats = statsFor(p.id, biome === undefined ? {} : { biome });
    const n = Math.max(
      1,
      Math.floor(CROP_BASE_YIELD * Math.max(0, stats.gatherYield) * Math.max(0, stats.cropYield)),
    );

    ctx.store.txn('harvestCrop', (st) => {
      delete st.world.crops[cmd.crop];
      ctx.bus.emit({ e: 'CropHarvested', by: p.id, crop: cmd.crop });
      grant(st, p, [{ item, n }], at);
      awardXp(p, CROP_XP, stats);
      bump(p, 'cropsHarvested');
    });
    return Ok(undefined);
  }

  /**
   * Pick up a ground drop.
   *
   * A partial pickup leaves the remainder on the ground rather than taking what
   * fits and discarding the rest — the same no-loss rule the spill path exists
   * for, applied in the other direction.
   */
  function handlePickUp(cmd: PickUpCmd, by: string): Result {
    const s = ctx.store.state;
    const p = s.players[by];
    if (p === undefined) return Err('notFound');
    const drop = s.world.drops[cmd.drop];
    if (drop === undefined) return Err('notFound');
    if (!withinRange(p, drop.x, drop.y, BALANCE.player.pickupRange)) return Err('outOfRange');

    const result = addItem(p.inventory, drop.item, drop.n);
    const moved = drop.n - result.overflow;
    if (moved <= 0) return Err('inventoryFull');

    ctx.store.txn('pickUp', (st) => {
      p.inventory = result.inv;
      if (result.overflow > 0) drop.n = result.overflow;
      else delete st.world.drops[cmd.drop];
      ctx.bus.emit({
        e: 'ItemGained',
        by: p.id,
        item: drop.item,
        n: moved,
        at: { x: drop.x, y: drop.y },
      });
    });
    return Ok(undefined);
  }

  // -------------------------------------------------------------------------
  // The system
  // -------------------------------------------------------------------------

  return {
    name: 'HarvestSystem',
    handles,

    handle(cmd: Command, by: string): Result {
      // Every command here mutates the shared world — node hp, ground drops,
      // crops — so a client applying them locally would diverge from the host
      // and be corrected on the next sync. The client's job is to send the
      // intent; the host's is to resolve it.
      if (!ctx.isHost()) return Err('notHost');

      switch (cmd.t) {
        case 'Harvest':
          return handleHarvest(cmd, by);
        case 'Fish':
          return handleFish(cmd, by);
        case 'Dig':
          return handleDig(cmd, by);
        case 'PlantSeed':
          return handlePlantSeed(cmd, by);
        case 'HarvestCrop':
          return handleHarvestCrop(cmd, by);
        case 'PickUp':
          return handlePickUp(cmd, by);
        default:
          return Err('malformed');
      }
    },

    /** Node respawn and drop expiry. Host-only: both are shared-world facts. */
    update(tick: Tick): void {
      if (!ctx.isHost()) return;
      const s = ctx.store.state;

      const respawned: ResourceNodeEntity[] = [];
      for (const id of Object.keys(s.world.resources).sort()) {
        const node = s.world.resources[id];
        if (node === undefined || node.hp > 0) continue;
        if (tick < node.respawnAt) continue;
        respawned.push(node);
      }

      const expired: string[] = [];
      for (const id of Object.keys(s.world.drops).sort()) {
        const drop = s.world.drops[id];
        if (drop !== undefined && tick >= drop.expiresAt) expired.push(id);
      }

      if (respawned.length === 0 && expired.length === 0) return;

      ctx.store.txn('harvest:tick', (st) => {
        for (const node of respawned) {
          node.hp = NODES[node.node].hp;
          node.respawnAt = asTick(0);
          ctx.bus.emit({ e: 'NodeRespawned', node: node.id });
        }
        // Expiry is here rather than in TimeSystem because this system is what
        // creates ground drops; an unvisited parcel would otherwise accumulate
        // them for the lifetime of the world.
        for (const id of expired) delete st.world.drops[id];
      });
    },
  };
}
