/**
 * Crafting: hand recipes, station jobs, station buffers.
 *
 * Handles: Craft, CancelJob, CollectOutput.
 * Emits:   Crafted, JobQueued, JobCompleted, StructureProduced, ItemGained,
 *          ItemLost, XpGained.
 * Mutates: players.<id>.{inventory,xp,stats},
 *          world.structures.<id>.{job,buffer}
 *
 * BULK CRAFTING IS ATOMIC, and that is the load-bearing property of this file.
 * A bulk craft that consumed the inputs and produced nothing is the worst
 * possible outcome — worse than a rejection, because the player cannot tell it
 * from a crash. So every craft is validated against the FULL cost for the FULL
 * count on a clone of the inventory, and the clone is committed only if every
 * removal and every insertion succeeded. There is no code path that removes an
 * input before the whole transaction is known to be affordable.
 *
 * XP IS CREDITED TO WHOEVER QUEUED THE WORK. `StructureJob.owner` carries the
 * seat, and completion looks the owner up rather than crediting whoever happens
 * to be standing there or whoever collects the output. A station that farmed XP
 * for a bystander would make co-op adversarial.
 *
 * JOB SHAPE — read this before writing BuildSystem or AutomationSystem:
 *   - `job.count`     units still to produce, INCLUDING the one in progress.
 *   - `job.remaining` ticks left on the CURRENT unit only.
 * One unit resolves at a time, so a full buffer stalls at a unit boundary
 * without losing progress, and `CancelJob` can refund exactly the un-started
 * units (`count - 1`) from state alone with nothing cached outside GameState.
 *
 * `build_*` recipes are NOT handled here: placing a structure is BuildSystem's,
 * and a structure is not an item that can go in a bag.
 */

import type { CancelJobCmd, CollectOutputCmd, Command, CommandKind, CraftCmd } from '../core/Commands';
import { Err, Ok } from '../core/types';
import type { EntityId, PlayerId, PlayerNum, Result } from '../core/types';
import type { System, SystemCtx } from '../core/System';
import type { GameState } from '../state/GameState';
import type { PlayerState } from '../state/PlayerState';
import type { StructureEntity } from '../state/WorldState';
import { BALANCE } from '../data/balance';
import { RECIPES } from '../data/recipes';
import { STRUCTURES } from '../data/structures';
import { TILE_SIZE } from '../data/ids/world';
import type { ItemId } from '../data/ids';
import type { RecipeDef } from '../data/schema/items';
import type { StatBlock } from '../data/schema/effects';
import { effectiveStats } from './effects/aggregate';
import { evalAll } from './effects/conditions';
import { addManyItems, cloneInventory, removeItem, type ItemStack, type MutableInventory } from './inventory/ops';

/** Sanity bound on a bulk craft. Above this the request is a client bug. */
const MAX_BULK = 1000;

/** Cost reduction is capped so a stacked build can never make a recipe free. */
const MAX_COST_REDUCTION = 0.9;

const RECIPE_TABLE = RECIPES as Record<string, RecipeDef | undefined>;

export function createCraftingSystem(ctx: SystemCtx): System {
  const handles: readonly CommandKind[] = ['Craft', 'CancelJob', 'CollectOutput'];

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------

  function statsFor(playerId: PlayerId, structure?: StructureEntity): StatBlock {
    return effectiveStats(
      ctx.store.state,
      playerId,
      structure === undefined ? {} : { structure: structure.def },
    );
  }

  function structureCentre(st: StructureEntity): { x: number; y: number } {
    const fp = STRUCTURES[st.def].placement.footprint;
    return { x: (st.tx + fp[0] / 2) * TILE_SIZE, y: (st.ty + fp[1] / 2) * TILE_SIZE };
  }

  function inReach(p: PlayerState, st: StructureEntity, stats: StatBlock): boolean {
    const centre = structureCentre(st);
    const range = BALANCE.player.interactRange + Math.max(0, stats.structureRange) * TILE_SIZE;
    const dx = p.x - centre.x;
    const dy = p.y - centre.y;
    return dx * dx + dy * dy <= range * range;
  }

  /** The player occupying a seat, or undefined. Ids are visited in sorted order
   *  so two peers resolve an ambiguous seat identically. */
  function playerBySeat(s: GameState, num: PlayerNum): PlayerState | undefined {
    for (const id of Object.keys(s.players).sort()) {
      const p = s.players[id];
      if (p !== undefined && p.num === num) return p;
    }
    return undefined;
  }

  /**
   * Total input cost for `count` units, after `craftCostReduction`.
   *
   * Reduction is applied to the TOTAL rather than per unit, so bulk crafting
   * actually benefits from it instead of rounding the saving away on every unit.
   * A recipe can never cost zero of an ingredient it requires.
   */
  function totalCost(def: RecipeDef, count: number, stats: StatBlock): ItemStack[] {
    const cut = Math.min(MAX_COST_REDUCTION, Math.max(0, stats.craftCostReduction));
    const out: ItemStack[] = [];
    for (const input of def.inputs) {
      const raw = input.n * count;
      if (raw <= 0) continue;
      out.push({ item: input.item, n: Math.max(1, Math.ceil(raw * (1 - cut))) });
    }
    return out;
  }

  function outputsFor(def: RecipeDef, count: number): ItemStack[] {
    const out: ItemStack[] = [];
    for (const o of def.outputs) {
      if (o.n * count > 0) out.push({ item: o.item, n: o.n * count });
    }
    return out;
  }

  /**
   * Spend `cost` on a clone.
   *
   * Returns null if ANY line is short — the caller therefore never sees a
   * partially-drained inventory, which is how atomicity is enforced rather than
   * merely intended.
   */
  function afterSpending(inv: MutableInventory, cost: readonly ItemStack[]): MutableInventory | null {
    let cur: MutableInventory = inv;
    for (const line of cost) {
      const r = removeItem(cur, line.item, line.n);
      if (r.removed < line.n) return null;
      cur = r.inv;
    }
    return cur;
  }

  function ticksPerUnit(def: RecipeDef, stats: StatBlock): number {
    const speed = Math.max(0.1, stats.craftSpeed);
    return Math.max(1, Math.round(def.ticks / speed));
  }

  function awardXp(p: PlayerState, base: number, stats: StatBlock): void {
    const amount = Math.max(0, Math.round(base * Math.max(0, stats.xpGain)));
    if (amount === 0) return;
    p.xp += amount;
    ctx.bus.emit({ e: 'XpGained', player: p.id, amount });
  }

  /** Buffer capacity, or null for unlimited (the schema's meaning of absent). */
  function bufferCapOf(st: StructureEntity): number | null {
    return STRUCTURES[st.def].bufferCap ?? null;
  }

  function bufferTotal(st: StructureEntity): number {
    let total = 0;
    for (const key of Object.keys(st.buffer).sort()) total += st.buffer[key as ItemId] ?? 0;
    return total;
  }

  // -------------------------------------------------------------------------
  // Craft
  // -------------------------------------------------------------------------

  function handleCraft(cmd: CraftCmd, by: string): Result {
    const s = ctx.store.state;
    const p = s.players[by];
    if (p === undefined) return Err('notFound');
    if (p.health <= 0) return Err('wrongState');
    if (!Number.isInteger(cmd.count) || cmd.count < 1 || cmd.count > MAX_BULK) return Err('malformed');

    const def = RECIPE_TABLE[cmd.recipe];
    if (def === undefined) return Err('notFound');
    // Structure recipes are BuildSystem's: they place a building rather than
    // producing an item, and their cost check has to run against placement too.
    if (def.group === 'structure') return Err('notPermitted');

    if (def.unlockedBy !== undefined && !p.skills.includes(def.unlockedBy)) return Err('recipeLocked');
    if (!evalAll(s, p.id, def.requires)) return Err('recipeLocked');

    // --- station -----------------------------------------------------------
    let station: StructureEntity | undefined;
    if (def.station === 'hand') {
      // A hand recipe is craftable anywhere; naming a station is harmless and
      // ignored rather than refused, since the UI may pass the open panel's id.
      station = undefined;
    } else {
      if (cmd.station === null) return Err('wrongState');
      station = s.world.structures[cmd.station];
      if (station === undefined) return Err('notFound');
      if (station.def !== def.station) return Err('wrongState');
    }

    const stats = statsFor(p.id, station);
    if (station !== undefined && !inReach(p, station, stats)) return Err('outOfRange');

    // --- cost, validated in full before anything is spent -------------------
    const cost = totalCost(def, cmd.count, stats);
    const spent = afterSpending(cloneInventory(p.inventory), cost);
    if (spent === null) return Err('insufficientItems');

    // --- instant ------------------------------------------------------------
    if (def.ticks <= 0 || station === undefined) {
      const outputs = outputsFor(def, cmd.count);
      const filled = addManyItems(spent, outputs);
      // Refuse rather than spill: the player asked for items in their bag, and
      // scattering a bulk craft on the floor is a worse surprise than a refusal.
      if (filled.overflow.length > 0) return Err('inventoryFull');

      ctx.store.txn('craft', () => {
        p.inventory = filled.inv;
        for (const line of cost) ctx.bus.emit({ e: 'ItemLost', by: p.id, item: line.item, n: line.n });
        for (const o of outputs) ctx.bus.emit({ e: 'ItemGained', by: p.id, item: o.item, n: o.n });
        p.stats.itemsCrafted += cmd.count;
        awardXp(p, def.xp * cmd.count, stats);
        ctx.bus.emit({ e: 'Crafted', by: p.id, recipe: def.id, count: cmd.count });
      });
      return Ok(undefined);
    }

    // --- timed job ----------------------------------------------------------
    // Queueing mutates a shared structure, so only the host may resolve it.
    if (!ctx.isHost()) return Err('notHost');
    if (station.job !== null) return Err('occupied');

    const perUnit = ticksPerUnit(def, stats);
    const target = station;
    ctx.store.txn('craft:queue', () => {
      p.inventory = spent;
      for (const line of cost) ctx.bus.emit({ e: 'ItemLost', by: p.id, item: line.item, n: line.n });
      target.job = { recipe: def.id, remaining: perUnit, count: cmd.count, owner: p.num };
      ctx.bus.emit({ e: 'JobQueued', station: target.id, recipe: def.id, count: cmd.count });
    });
    return Ok(undefined);
  }

  // -------------------------------------------------------------------------
  // CancelJob
  // -------------------------------------------------------------------------

  /**
   * Cancel a running job, refunding only the un-started units.
   *
   * The unit currently in progress is forfeit. That is the honest accounting: it
   * has consumed station time, and refunding it would make cancel-and-requeue a
   * free way to reset a long job. `count - 1` is derivable from state alone,
   * which is why the job carries per-unit ticks rather than a total.
   */
  function handleCancelJob(cmd: CancelJobCmd, by: string): Result {
    if (!ctx.isHost()) return Err('notHost');
    const s = ctx.store.state;
    const p = s.players[by];
    if (p === undefined) return Err('notFound');
    const st = s.world.structures[cmd.station];
    if (st === undefined) return Err('notFound');
    const job = st.job;
    if (job === null) return Err('wrongState');

    const def = RECIPE_TABLE[job.recipe];
    const unstarted = Math.max(0, job.count - 1);
    const owner = playerBySeat(s, job.owner);
    // Refund goes to the player who paid, not the one pressing cancel.
    const recipient = owner ?? p;
    const stats = statsFor(recipient.id, st);

    let refund: ItemStack[] = [];
    let inv: MutableInventory = cloneInventory(recipient.inventory);
    if (def !== undefined && unstarted > 0) {
      refund = totalCost(def, unstarted, stats);
      const back = addManyItems(inv, refund);
      inv = back.inv;
      // Anything that will not fit stays nowhere — so refuse, and let the player
      // make room. Losing a bulk refund to a full bag would be indefensible.
      if (back.overflow.length > 0) return Err('inventoryFull');
    }

    const target = st;
    ctx.store.txn('cancelJob', () => {
      target.job = null;
      if (refund.length === 0) return;
      recipient.inventory = inv;
      for (const line of refund) {
        ctx.bus.emit({ e: 'ItemGained', by: recipient.id, item: line.item, n: line.n });
      }
    });
    return Ok(undefined);
  }

  // -------------------------------------------------------------------------
  // CollectOutput
  // -------------------------------------------------------------------------

  function handleCollectOutput(cmd: CollectOutputCmd, by: string): Result {
    if (!ctx.isHost()) return Err('notHost');
    const s = ctx.store.state;
    const p = s.players[by];
    if (p === undefined) return Err('notFound');
    const st = s.world.structures[cmd.structure];
    if (st === undefined) return Err('notFound');

    const stats = statsFor(p.id, st);
    if (!inReach(p, st, stats)) return Err('outOfRange');

    // Sorted keys: which item is collected first when the bag fills mid-transfer
    // is observable, so it must not depend on insertion order.
    const keys = Object.keys(st.buffer).sort();
    // Distinguished from `inventoryFull` on purpose: "there is nothing here" and
    // "your bag is full" need different words in front of the player.
    if (keys.length === 0) return Err('wrongState');
    let inv: MutableInventory = cloneInventory(p.inventory);
    const moved: ItemStack[] = [];
    const left = new Map<string, number>();

    for (const key of keys) {
      const item = key as ItemId;
      const have = st.buffer[item] ?? 0;
      if (have <= 0) continue;
      const r = addManyItems(inv, [{ item, n: have }]);
      inv = r.inv;
      const over = r.overflow[0]?.n ?? 0;
      if (have - over > 0) moved.push({ item, n: have - over });
      left.set(key, over);
    }

    if (moved.length === 0) return Err('inventoryFull');

    const target = st;
    ctx.store.txn('collectOutput', () => {
      p.inventory = inv;
      for (const [key, over] of [...left.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
        const item = key as ItemId;
        if (over <= 0) delete target.buffer[item];
        else target.buffer[item] = over;
      }
      for (const line of moved) ctx.bus.emit({ e: 'ItemGained', by: p.id, item: line.item, n: line.n });
    });
    return Ok(undefined);
  }

  // -------------------------------------------------------------------------
  // Job advancement
  // -------------------------------------------------------------------------

  /**
   * Advance one station by one tick.
   *
   * Returns true if anything changed, so the caller can skip the transaction on
   * an idle world — stations are numerous and most of them are idle.
   */
  function advance(s: GameState, st: StructureEntity): boolean {
    const job = st.job;
    if (job === null) return false;

    const def = RECIPE_TABLE[job.recipe];
    if (def === undefined) {
      // The recipe vanished under us (a save from a build that had it). Drop the
      // job rather than looping forever on something that can never complete.
      st.job = null;
      return true;
    }

    if (job.remaining > 0) {
      job.remaining -= 1;
      if (job.remaining > 0) return true;
    }

    // The unit is done; try to bank it.
    const outputs = outputsFor(def, 1);
    const cap = bufferCapOf(st);
    if (cap !== null) {
      let adding = 0;
      for (const o of outputs) adding += o.n;
      // STALL, do not delete. `remaining` stays at 0 so the unit retries every
      // tick until the buffer drains — a station that discarded its output
      // because nobody collected is silent theft.
      if (bufferTotal(st) + adding > cap) return true;
    }

    for (const o of outputs) {
      st.buffer[o.item] = (st.buffer[o.item] ?? 0) + o.n;
      ctx.bus.emit({ e: 'StructureProduced', structure: st.id, item: o.item, n: o.n });
    }

    const owner = playerBySeat(s, job.owner);
    if (owner !== undefined) {
      const stats = statsFor(owner.id, st);
      owner.stats.itemsCrafted += 1;
      awardXp(owner, def.xp, stats);
      ctx.bus.emit({ e: 'Crafted', by: owner.id, recipe: def.id, count: 1 });
    }

    job.count -= 1;
    if (job.count <= 0) {
      st.job = null;
      ctx.bus.emit({ e: 'JobCompleted', station: st.id, recipe: def.id });
      return true;
    }

    const ownerStats = owner === undefined ? undefined : statsFor(owner.id, st);
    job.remaining = ownerStats === undefined ? Math.max(1, def.ticks) : ticksPerUnit(def, ownerStats);
    return true;
  }

  return {
    name: 'CraftingSystem',
    handles,

    handle(cmd: Command, by: string): Result {
      switch (cmd.t) {
        case 'Craft':
          return handleCraft(cmd, by);
        case 'CancelJob':
          return handleCancelJob(cmd, by);
        case 'CollectOutput':
          return handleCollectOutput(cmd, by);
        default:
          return Err('malformed');
      }
    },

    update(): void {
      // Job progress is shared-world state. A client advancing it locally would
      // finish a job a few ticks early and then be corrected, which reads as the
      // progress bar jumping backwards.
      if (!ctx.isHost()) return;
      const s = ctx.store.state;

      // Sorted ids: completion order decides who fills a shared buffer first.
      const ids: EntityId[] = [];
      for (const id of Object.keys(s.world.structures).sort()) {
        const st = s.world.structures[id];
        if (st !== undefined && st.job !== null) ids.push(st.id);
      }
      if (ids.length === 0) return;

      ctx.store.txn('crafting:tick', (st) => {
        for (const id of ids) {
          const structure = st.world.structures[id];
          if (structure !== undefined) advance(st, structure);
        }
      });
    },
  };
}
