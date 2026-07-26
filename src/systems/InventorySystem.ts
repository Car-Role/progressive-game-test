/**
 * Inventory, gear, hotbar, containers and consumables.
 *
 * Handles: MoveItem, DropItem, UseItem, Equip, Unequip, SetHotbar,
 *          SortInventory, Deposit, Withdraw.
 * Emits:   ItemGained, ItemLost, PlayerHealed, BuffApplied.
 * Mutates: players.<id>.{inventory,hotbar,gear,health,energy,buffs,cooldowns,stats},
 *          world.{drops,structures.<id>.buffer,entityCounters}
 *
 * All the stack arithmetic lives in `inventory/ops.ts`, which is pure and
 * returns new inventories. This file is the part that must not lose anything,
 * and it uses that purity as its safety mechanism: every multi-step change is
 * applied to a CLONE, validated, and committed only if every step succeeded.
 * "Removed the item, then failed to place it" is the bug class this shape makes
 * unreachable.
 *
 * HOTBAR COHERENCE POLICY — the hotbar follows the ITEM, not the index.
 *
 * `SetHotbar` stores an inventory index, so any command that rearranges the
 * inventory can leave a hotbar entry pointing at whatever now occupies that
 * slot. Silently re-binding a hotbar key to a different item is a real bug: a
 * player presses 3 expecting a healing potion and throws a bomb. The policy
 * here, applied uniformly:
 *
 *   - `move`  (whole stack into an empty slot) — the reference moves with it.
 *   - `swap`  (two stacks exchange places)     — both references follow.
 *   - `merge` (source folded into a match)     — the source reference retargets
 *                                                to the destination, because the
 *                                                stack the player bound is now
 *                                                there.
 *   - `split` (source survives at `from`)      — references are untouched; the
 *                                                new partial stack is not bound.
 *   - a slot emptied by `DropItem`/`Deposit`   — the reference is CLEARED.
 *   - `SortInventory`                          — every reference is re-resolved
 *                                                by item id to the item's new
 *                                                first slot, or cleared if the
 *                                                item is gone.
 *   - a backpack shrink                        — references past the new end are
 *                                                cleared (and the shrink itself
 *                                                is refused if it would orphan
 *                                                an item).
 */

import type {
  Command,
  CommandKind,
  DepositCmd,
  DropItemCmd,
  EquipCmd,
  MoveItemCmd,
  SetHotbarCmd,
  UnequipCmd,
  UseItemCmd,
  WithdrawCmd,
} from '../core/Commands';
import { Err, Ok, asTick, makeEntityId } from '../core/types';
import type { EntityId, PlayerId, PlayerNum, Result } from '../core/types';
import type { System, SystemCtx } from '../core/System';
import type { GameState } from '../state/GameState';
import type { PlayerState } from '../state/PlayerState';
import type { StructureEntity } from '../state/WorldState';
import { BASE_INVENTORY_SLOTS } from '../state/createState';
import { BALANCE } from '../data/balance';
import { ACCESSORIES } from '../data/accessories';
import { CONSUMABLES } from '../data/consumables';
import { STRUCTURES } from '../data/structures';
import { TOOLS } from '../data/tools';
import { TILE_SIZE } from '../data/ids/world';
import type { GearSlot, ItemId, StructureId } from '../data/ids';
import type { ConsumableDef } from '../data/schema/items';
import type { EffectSpec, StatBlock } from '../data/schema/effects';
import { effectiveStats } from './effects/aggregate';
import {
  cloneInventory,
  moveSlot,
  removeItem,
  sortInventory,
  stackSizeOf,
  addItem,
  type MoveKind,
  type MutableInventory,
} from './inventory/ops';

/** Containers `Deposit`/`Withdraw` accept. Everything else is a station. */
const CONTAINERS: readonly StructureId[] = ['storage_chest', 'vault'];

type GearDef = (typeof TOOLS)[keyof typeof TOOLS];
const TOOL_TABLE = TOOLS as Record<string, GearDef | undefined>;
const ACCESSORY_TABLE = ACCESSORIES as Record<string, (typeof ACCESSORIES)[keyof typeof ACCESSORIES] | undefined>;
const CONSUMABLE_TABLE = CONSUMABLES as Record<string, ConsumableDef | undefined>;

export function createInventorySystem(ctx: SystemCtx): System {
  const handles: readonly CommandKind[] = [
    'MoveItem',
    'DropItem',
    'UseItem',
    'Equip',
    'Unequip',
    'SetHotbar',
    'SortInventory',
    'Deposit',
    'Withdraw',
  ];

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------

  function mint(s: GameState, num: PlayerNum): EntityId {
    const key = String(num);
    const next = (s.world.entityCounters[key] ?? 0) + 1;
    s.world.entityCounters[key] = next;
    return makeEntityId(num, next);
  }

  function statsFor(playerId: PlayerId): StatBlock {
    return effectiveStats(ctx.store.state, playerId);
  }

  function gearSlotOf(item: ItemId): GearSlot | null {
    const tool = TOOL_TABLE[item];
    if (tool !== undefined) return tool.slot;
    const acc = ACCESSORY_TABLE[item];
    if (acc !== undefined) return acc.slot;
    return null;
  }

  /**
   * Inventory slots an item grants by itself.
   *
   * Read straight off the accessory's modifiers rather than through
   * `aggregate`, because Equip/Unequip must know the capacity AFTER a swap in
   * order to validate it, and aggregating requires the swap to have happened.
   * Everything that is not the item being swapped still comes from the
   * aggregate, so there is no second source of truth for capacity.
   */
  function slotsFrom(item: ItemId | undefined): number {
    if (item === undefined) return 0;
    const acc = ACCESSORY_TABLE[item];
    if (acc === undefined) return 0;
    let n = 0;
    for (const m of acc.mods) {
      if (m.stat === 'inventorySlots' && m.op === 'add') n += m.value;
    }
    return n;
  }

  function capacity(stats: StatBlock, delta = 0): number {
    return Math.max(BASE_INVENTORY_SLOTS, Math.floor(BASE_INVENTORY_SLOTS + stats.inventorySlots + delta));
  }

  /**
   * Grow or shrink a candidate inventory to `cap`.
   *
   * Returns null when the shrink would orphan an occupied slot. That refusal is
   * the whole point: a smaller backpack must never be a way to delete items,
   * and "drop them on the floor" is not acceptable either — the player did not
   * ask to unpack their bag onto the ground.
   */
  function resized(inv: MutableInventory, cap: number): MutableInventory | null {
    if (inv.length === cap) return inv;
    if (cap > inv.length) {
      const out = inv.slice();
      while (out.length < cap) out.push(null);
      return out;
    }
    for (let i = cap; i < inv.length; i++) {
      if (inv[i] !== null) return null;
    }
    return inv.slice(0, cap);
  }

  /** Drop hotbar references that no longer address a real slot. */
  function clampHotbar(p: PlayerState): void {
    for (let i = 0; i < p.hotbar.length; i++) {
      const ref = p.hotbar[i];
      if (ref === null || ref === undefined) continue;
      if (ref < 0 || ref >= p.inventory.length || p.inventory[ref] === null) p.hotbar[i] = null;
    }
  }

  /** Apply the follow-the-item policy for one `moveSlot` outcome. */
  function remapHotbar(p: PlayerState, from: number, to: number, kind: MoveKind): void {
    for (let i = 0; i < p.hotbar.length; i++) {
      const ref = p.hotbar[i];
      if (ref === null || ref === undefined) continue;
      switch (kind) {
        case 'move':
        case 'merge':
          if (ref === from) p.hotbar[i] = to;
          break;
        case 'swap':
          if (ref === from) p.hotbar[i] = to;
          else if (ref === to) p.hotbar[i] = from;
          break;
        case 'split':
        case 'none':
          break;
      }
    }
  }

  function withinRange(p: PlayerState, x: number, y: number, range: number): boolean {
    const dx = p.x - x;
    const dy = p.y - y;
    return dx * dx + dy * dy <= range * range;
  }

  function structureCentre(st: StructureEntity): { x: number; y: number } {
    const fp = STRUCTURES[st.def].placement.footprint;
    return { x: (st.tx + fp[0] / 2) * TILE_SIZE, y: (st.ty + fp[1] / 2) * TILE_SIZE };
  }

  function bufferTotal(buffer: StructureEntity['buffer']): number {
    let total = 0;
    for (const key of Object.keys(buffer).sort()) {
      total += buffer[key as ItemId] ?? 0;
    }
    return total;
  }

  // -------------------------------------------------------------------------
  // MoveItem / SortInventory / SetHotbar
  // -------------------------------------------------------------------------

  function handleMoveItem(cmd: MoveItemCmd, by: string): Result {
    const p = ctx.store.state.players[by];
    if (p === undefined) return Err('notFound');
    const n = p.inventory.length;
    if (!Number.isInteger(cmd.from) || !Number.isInteger(cmd.to)) return Err('malformed');
    if (cmd.from < 0 || cmd.from >= n || cmd.to < 0 || cmd.to >= n) return Err('malformed');
    if (cmd.n !== undefined && (!Number.isInteger(cmd.n) || cmd.n <= 0)) return Err('malformed');

    const result = moveSlot(p.inventory, cmd.from, cmd.to, cmd.n);
    // `none` means the move was refused by the algebra — a partial drop onto a
    // different item, or a full destination stack. Reporting it lets the UI say
    // why instead of appearing to ignore the drag.
    if (result.kind === 'none') return Err('wrongState');

    ctx.store.txn('moveItem', () => {
      p.inventory = result.inv;
      remapHotbar(p, cmd.from, cmd.to, result.kind);
      clampHotbar(p);
    });
    return Ok(undefined);
  }

  function handleSortInventory(by: string): Result {
    const p = ctx.store.state.players[by];
    if (p === undefined) return Err('notFound');

    // Capture what each hotbar key POINTED AT before the layout changes, so the
    // reference can be re-resolved by item rather than left dangling.
    const bound: (ItemId | null)[] = p.hotbar.map((ref) => {
      if (ref === null || ref === undefined) return null;
      return p.inventory[ref]?.item ?? null;
    });
    const sorted = sortInventory(p.inventory);

    ctx.store.txn('sortInventory', () => {
      p.inventory = sorted;
      for (let i = 0; i < p.hotbar.length; i++) {
        const item = bound[i] ?? null;
        if (item === null) {
          p.hotbar[i] = null;
          continue;
        }
        const at = sorted.findIndex((sl) => sl !== null && sl.item === item);
        p.hotbar[i] = at < 0 ? null : at;
      }
    });
    return Ok(undefined);
  }

  function handleSetHotbar(cmd: SetHotbarCmd, by: string): Result {
    const p = ctx.store.state.players[by];
    if (p === undefined) return Err('notFound');
    if (!Number.isInteger(cmd.index) || cmd.index < 0 || cmd.index >= p.hotbar.length) return Err('malformed');
    if (cmd.invSlot !== null) {
      if (!Number.isInteger(cmd.invSlot) || cmd.invSlot < 0 || cmd.invSlot >= p.inventory.length) {
        return Err('malformed');
      }
    }
    ctx.store.txn('setHotbar', () => {
      p.hotbar[cmd.index] = cmd.invSlot;
    });
    return Ok(undefined);
  }

  // -------------------------------------------------------------------------
  // Equip / Unequip
  // -------------------------------------------------------------------------

  function handleEquip(cmd: EquipCmd, by: string): Result {
    const p = ctx.store.state.players[by];
    if (p === undefined) return Err('notFound');
    if (!Number.isInteger(cmd.slot) || cmd.slot < 0 || cmd.slot >= p.inventory.length) return Err('malformed');
    const held = p.inventory[cmd.slot];
    if (held === null || held === undefined) return Err('notFound');

    const gear = gearSlotOf(held.item);
    if (gear === null) return Err('wrongState');
    // Equippables stack to 1, so a slot holding several is corrupt state rather
    // than a case to support: splitting one off silently would hide the corruption.
    if (held.n !== 1 || stackSizeOf(held.item) !== 1) return Err('malformed');

    const previous = p.gear[gear];
    const stats = statsFor(p.id);
    const cap = capacity(stats, slotsFrom(held.item) - slotsFrom(previous));

    const candidate = cloneInventory(p.inventory);
    candidate[cmd.slot] = previous === undefined ? null : { item: previous, n: 1 };
    const sized = resized(candidate, cap);
    // A backpack DOWNGRADE is a shrink, and gets the same refusal an unequip does.
    if (sized === null) return Err('inventoryFull');

    ctx.store.txn('equip', () => {
      p.gear[gear] = held.item;
      p.inventory = sized;
      clampHotbar(p);
    });
    return Ok(undefined);
  }

  function handleUnequip(cmd: UnequipCmd, by: string): Result {
    const p = ctx.store.state.players[by];
    if (p === undefined) return Err('notFound');
    const held = p.gear[cmd.gear];
    if (held === undefined) return Err('notFound');

    const stats = statsFor(p.id);
    const cap = capacity(stats, -slotsFrom(held));

    const sized = resized(cloneInventory(p.inventory), cap);
    if (sized === null) return Err('inventoryFull');
    const free = sized.indexOf(null);
    // Nowhere to put the item we just took off. Rejecting is the only honest
    // outcome; the alternatives are deleting it or spitting it on the floor.
    if (free < 0) return Err('inventoryFull');
    sized[free] = { item: held, n: 1 };

    ctx.store.txn('unequip', () => {
      delete p.gear[cmd.gear];
      p.inventory = sized;
      clampHotbar(p);
    });
    return Ok(undefined);
  }

  // -------------------------------------------------------------------------
  // DropItem
  // -------------------------------------------------------------------------

  function handleDropItem(cmd: DropItemCmd, by: string): Result {
    const s = ctx.store.state;
    const p = s.players[by];
    if (p === undefined) return Err('notFound');
    if (!Number.isInteger(cmd.slot) || cmd.slot < 0 || cmd.slot >= p.inventory.length) return Err('malformed');
    if (!Number.isInteger(cmd.n) || cmd.n <= 0) return Err('malformed');
    const held = p.inventory[cmd.slot];
    if (held === null || held === undefined) return Err('notFound');

    const take = Math.min(cmd.n, held.n);
    const candidate = cloneInventory(p.inventory);
    const slot = candidate[cmd.slot];
    if (slot === null || slot === undefined) return Err('notFound');
    candidate[cmd.slot] = slot.n === take ? null : { item: slot.item, n: slot.n - take };

    ctx.store.txn('dropItem', (st) => {
      p.inventory = candidate;
      const id = mint(st, p.num);
      st.world.drops[id] = {
        id,
        item: held.item,
        n: take,
        x: p.x,
        y: p.y,
        expiresAt: asTick(st.world.tick + BALANCE.world.dropLifetimeTicks),
      };
      ctx.bus.emit({ e: 'ItemLost', by: p.id, item: held.item, n: take });
      clampHotbar(p);
    });
    return Ok(undefined);
  }

  // -------------------------------------------------------------------------
  // UseItem
  // -------------------------------------------------------------------------

  /**
   * Apply one effect.
   *
   * The world-changing specs (`spawnNodes`, `damageArea`, `teleport`, ...) are
   * deliberately no-ops here: they belong to the combat and world systems, and
   * the Command vocabulary offers no way to hand them over. Listing them
   * explicitly rather than falling through a `default` means adding an
   * `EffectSpec` variant is a compile error in this file rather than a scroll
   * that quietly does nothing.
   */
  function applyEffect(p: PlayerState, spec: EffectSpec, stats: StatBlock, potency: number): void {
    switch (spec.e) {
      case 'heal': {
        const maxHealth = Math.max(1, stats.maxHealth);
        const amount = Math.max(0, Math.round(spec.n * potency));
        const before = p.health;
        p.health = Math.min(maxHealth, p.health + amount);
        const healed = p.health - before;
        if (healed > 0) ctx.bus.emit({ e: 'PlayerHealed', player: p.id, amount: healed });
        break;
      }
      case 'energy': {
        const maxEnergy = Math.max(1, stats.maxEnergy);
        p.energy = Math.min(maxEnergy, p.energy + Math.max(0, spec.n * potency));
        break;
      }
      case 'buff': {
        const ticks = Math.max(1, Math.round(spec.ticks * Math.max(0, stats.buffDuration)));
        const expiresAt = asTick(ctx.store.state.world.tick + ticks);
        const existing = p.buffs.findIndex((b) => b.tag === spec.tag);
        const entry = { tag: spec.tag, mods: [...spec.mods], expiresAt, source: spec.tag };
        // Same tag REFRESHES rather than stacks, which is what stops a player
        // queueing eight blessings and walking around permanently doubled.
        if (existing >= 0) p.buffs[existing] = entry;
        else p.buffs.push(entry);
        ctx.bus.emit({ e: 'BuffApplied', player: p.id, tag: spec.tag, ticks });
        break;
      }
      case 'damageArea':
      case 'spawnNodes':
      case 'teleport':
      case 'reveal':
      case 'growCrops':
      case 'summonBoss':
      case 'transformEnemies':
        break;
      default: {
        const _never: never = spec;
        void _never;
        break;
      }
    }
  }

  function handleUseItem(cmd: UseItemCmd, by: string): Result {
    const s = ctx.store.state;
    const p = s.players[by];
    if (p === undefined) return Err('notFound');
    if (!Number.isInteger(cmd.slot) || cmd.slot < 0 || cmd.slot >= p.inventory.length) return Err('malformed');
    const held = p.inventory[cmd.slot];
    if (held === null || held === undefined) return Err('notFound');

    const def = CONSUMABLE_TABLE[held.item];
    if (def === undefined) return Err('wrongState');

    // Keyed by KIND, not by item: a potion cooldown must not stop a player
    // eating bread, and one shared cooldown would make food and potions
    // compete for the same second.
    const key = `use:${def.kind}`;
    const ready = p.cooldowns[key] ?? 0;
    if (s.world.tick < ready) return Err('onCooldown');

    const stats = statsFor(p.id);
    const potency =
      def.kind === 'potion'
        ? Math.max(0, stats.potionPotency)
        : def.kind === 'scroll'
          ? Math.max(0, stats.scrollPotency)
          : 1;

    const after = removeItem(p.inventory, held.item, 1);
    if (after.removed < 1) return Err('insufficientItems');

    ctx.store.txn('useItem', () => {
      p.inventory = after.inv;
      ctx.bus.emit({ e: 'ItemLost', by: p.id, item: def.id, n: 1 });
      p.cooldowns[key] = ctx.store.state.world.tick + Math.max(0, def.cooldownTicks);
      for (const spec of def.use) applyEffect(p, spec, stats, potency);
      if (def.kind === 'potion') p.stats.potionsDrunk += 1;
      else if (def.kind === 'scroll') p.stats.scrollsUsed += 1;
      clampHotbar(p);
    });
    return Ok(undefined);
  }

  // -------------------------------------------------------------------------
  // Containers
  // -------------------------------------------------------------------------

  function container(id: EntityId, p: PlayerState): Result<StructureEntity> {
    const st = ctx.store.state.world.structures[id];
    if (st === undefined) return Err('notFound');
    if (!CONTAINERS.includes(st.def)) return Err('wrongState');
    const centre = structureCentre(st);
    const stats = statsFor(p.id);
    const range = BALANCE.player.interactRange + Math.max(0, stats.structureRange) * TILE_SIZE;
    if (!withinRange(p, centre.x, centre.y, range)) return Err('outOfRange');
    return Ok(st);
  }

  function handleDeposit(cmd: DepositCmd, by: string): Result {
    const p = ctx.store.state.players[by];
    if (p === undefined) return Err('notFound');
    if (!Number.isInteger(cmd.slot) || cmd.slot < 0 || cmd.slot >= p.inventory.length) return Err('malformed');
    if (!Number.isInteger(cmd.n) || cmd.n <= 0) return Err('malformed');

    const found = container(cmd.container, p);
    if (!found.ok) return found;
    const st = found.value;

    const held = p.inventory[cmd.slot];
    if (held === null || held === undefined) return Err('notFound');

    // Absent `bufferCap` means unlimited, per the structure schema. Chests and
    // vaults declare none on purpose: a container the player must also manage
    // is not storage.
    const cap = STRUCTURES[st.def].bufferCap;
    const take = cap === undefined ? Math.min(cmd.n, held.n) : Math.min(cmd.n, held.n, cap - bufferTotal(st.buffer));
    if (take <= 0) return Err('inventoryFull');

    const candidate = cloneInventory(p.inventory);
    const slot = candidate[cmd.slot];
    if (slot === null || slot === undefined) return Err('notFound');
    candidate[cmd.slot] = slot.n === take ? null : { item: slot.item, n: slot.n - take };

    ctx.store.txn('deposit', () => {
      p.inventory = candidate;
      st.buffer[held.item] = (st.buffer[held.item] ?? 0) + take;
      ctx.bus.emit({ e: 'ItemLost', by: p.id, item: held.item, n: take });
      clampHotbar(p);
    });
    return Ok(undefined);
  }

  function handleWithdraw(cmd: WithdrawCmd, by: string): Result {
    const p = ctx.store.state.players[by];
    if (p === undefined) return Err('notFound');
    if (!Number.isInteger(cmd.n) || cmd.n <= 0) return Err('malformed');

    const found = container(cmd.container, p);
    if (!found.ok) return found;
    const st = found.value;

    const available = st.buffer[cmd.item] ?? 0;
    if (available <= 0) return Err('insufficientItems');
    const want = Math.min(cmd.n, available);

    const result = addItem(p.inventory, cmd.item, want);
    const moved = want - result.overflow;
    if (moved <= 0) return Err('inventoryFull');

    ctx.store.txn('withdraw', () => {
      p.inventory = result.inv;
      const left = available - moved;
      if (left <= 0) delete st.buffer[cmd.item];
      else st.buffer[cmd.item] = left;
      ctx.bus.emit({ e: 'ItemGained', by: p.id, item: cmd.item, n: moved });
    });
    return Ok(undefined);
  }

  // -------------------------------------------------------------------------
  // The system
  // -------------------------------------------------------------------------

  return {
    name: 'InventorySystem',
    handles,

    handle(cmd: Command, by: string): Result {
      switch (cmd.t) {
        // Player-owned state: the owning peer may apply these locally, and the
        // host re-validates the same way when the command arrives.
        case 'MoveItem':
          return handleMoveItem(cmd, by);
        case 'UseItem':
          return handleUseItem(cmd, by);
        case 'Equip':
          return handleEquip(cmd, by);
        case 'Unequip':
          return handleUnequip(cmd, by);
        case 'SetHotbar':
          return handleSetHotbar(cmd, by);
        case 'SortInventory':
          return handleSortInventory(by);

        // These three touch the shared world — a ground drop, a container's
        // buffer — so only the authoritative peer may resolve them.
        case 'DropItem':
          return ctx.isHost() ? handleDropItem(cmd, by) : Err('notHost');
        case 'Deposit':
          return ctx.isHost() ? handleDeposit(cmd, by) : Err('notHost');
        case 'Withdraw':
          return ctx.isHost() ? handleWithdraw(cmd, by) : Err('notHost');

        default:
          return Err('malformed');
      }
    },
  };
}
