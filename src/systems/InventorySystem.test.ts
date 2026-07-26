/**
 * InventorySystem.
 *
 * Two clusters carry the weight. First, HOTBAR COHERENCE: `SetHotbar` stores an
 * inventory index, so every rearranging command has to keep that reference
 * meaning the same item — a hotbar key silently re-bound to whatever moved into
 * the slot is a real bug, not a cosmetic one. Second, the BACKPACK SHRINK: an
 * unequip that would orphan occupied slots is rejected outright, and the tests
 * assert not only the rejection but that nothing was lost on the way to it.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { SimHarness } from '../test/fixtures/SimHarness';
import { createInventorySystem } from './InventorySystem';
import { setDefLookup, type DefLookup } from './effects/aggregate';
import { addItem, sortInventory, stackSizeOf } from './inventory/ops';
import { SKILLS } from '../data/skills';
import { TOOLS } from '../data/tools';
import { ACCESSORIES } from '../data/accessories';
import { CONSUMABLES } from '../data/consumables';
import { STRUCTURES } from '../data/structures';
import { TILE_SIZE } from '../data/ids/world';
import { BASE_INVENTORY_SLOTS } from '../state/createState';
import type { InventorySlot } from '../state/PlayerState';
import type { ItemId, StructureId } from '../data/ids';
import { asEntityId, asLandIndex, asPlayerNum, asTick, type EntityId } from '../core/types';
import { landAt } from '../world/worldgen';

type GearDef = (typeof TOOLS)[keyof typeof TOOLS];
type AccDef = (typeof ACCESSORIES)[keyof typeof ACCESSORIES];

function installRealLookup(): void {
  const tools = TOOLS as Record<string, GearDef | undefined>;
  const accessories = ACCESSORIES as Record<string, AccDef | undefined>;
  const lookup: DefLookup = {
    skill: (id) => SKILLS[id],
    tool: (id) => {
      const def = tools[id];
      if (def === undefined) return undefined;
      return { chain: def.chain, tier: def.tier, perks: def.perks.flatMap((p) => p.mods) };
    },
    accessory: (id) => {
      const def = accessories[id];
      if (def === undefined) return undefined;
      return { mods: def.mods, when: def.when, setWith: def.setWith, setBonus: def.setBonus };
    },
  };
  setDefLookup(lookup);
}

function sim(seed = 31): SimHarness {
  return new SimHarness({ seed, systems: [createInventorySystem] });
}

function player(h: SimHarness) {
  const p = h.state.players[h.me];
  if (p === undefined) throw new Error('no player');
  return p;
}

/** Write an exact inventory layout, bypassing all validation. */
function layout(h: SimHarness, slots: readonly (InventorySlot | null)[]): void {
  h.store.txn('test:layout', () => {
    const p = player(h);
    p.inventory = p.inventory.map((_, i) => {
      const wanted = slots[i];
      return wanted === undefined || wanted === null ? null : { item: wanted.item, n: wanted.n };
    });
  });
}

function stack(item: ItemId, n: number): InventorySlot {
  return { item, n };
}

function setHotbar(h: SimHarness, index: number, invSlot: number | null): void {
  h.store.txn('test:hotbar', () => {
    player(h).hotbar[index] = invSlot;
  });
}

let structureCounter = 0;

function placeStructure(h: SimHarness, def: StructureId, offsetTiles = 0): EntityId {
  const p = player(h);
  const tx = Math.floor(p.x / TILE_SIZE) + offsetTiles;
  const ty = Math.floor(p.y / TILE_SIZE);
  const id = asEntityId(`p1:test-st-${++structureCounter}`);
  h.store.txn('test:placeStructure', (s) => {
    s.world.structures[id] = {
      id,
      def,
      tx,
      ty,
      land: asLandIndex(landAt(tx * TILE_SIZE, ty * TILE_SIZE)),
      builtBy: asPlayerNum(1),
      progress: 0,
      buffer: {},
      job: null,
      nuclear: false,
      auraDirty: false,
    };
  });
  return id;
}

beforeEach(() => {
  installRealLookup();
  structureCounter = 0;
});

// ---------------------------------------------------------------------------
// Stacking primitives
// ---------------------------------------------------------------------------

describe('InventorySystem / stacking', () => {
  it('fills to the stack limit and reports the overflow rather than dropping it', () => {
    const cap = stackSizeOf('healing_potion');
    const empty: (InventorySlot | null)[] = [null];
    const result = addItem(empty, 'healing_potion', cap + 5);
    expect(result.inv[0]).toEqual({ item: 'healing_potion', n: cap });
    expect(result.overflow).toBe(5);
  });

  it('tops up a partial stack before opening a new slot', () => {
    const cap = stackSizeOf('healing_potion');
    const inv: (InventorySlot | null)[] = [null, stack('healing_potion', cap - 2)];
    const result = addItem(inv, 'healing_potion', 3);
    expect(result.inv[1]).toEqual({ item: 'healing_potion', n: cap });
    expect(result.inv[0]).toEqual({ item: 'healing_potion', n: 1 });
    expect(result.overflow).toBe(0);
  });

  it('never stacks tools', () => {
    expect(stackSizeOf('pickaxe_basic')).toBe(1);
    expect(stackSizeOf('backpack_leather')).toBe(1);
    const sorted = sortInventory([stack('pickaxe_basic', 1), stack('pickaxe_basic', 1), null]);
    expect(sorted[0]).toEqual({ item: 'pickaxe_basic', n: 1 });
    expect(sorted[1]).toEqual({ item: 'pickaxe_basic', n: 1 });
  });
});

// ---------------------------------------------------------------------------
// MoveItem
// ---------------------------------------------------------------------------

describe('InventorySystem / MoveItem', () => {
  it('moves a whole stack into an empty slot', () => {
    const h = sim();
    layout(h, [stack('wood', 10)]);
    h.do({ t: 'MoveItem', from: 0, to: 5 });
    expect(player(h).inventory[0]).toBeNull();
    expect(player(h).inventory[5]).toEqual({ item: 'wood', n: 10 });
  });

  it('splits a stack when a partial move targets an empty slot', () => {
    const h = sim();
    layout(h, [stack('wood', 10)]);
    h.do({ t: 'MoveItem', from: 0, to: 1, n: 4 });
    expect(player(h).inventory[0]).toEqual({ item: 'wood', n: 6 });
    expect(player(h).inventory[1]).toEqual({ item: 'wood', n: 4 });
  });

  it('merges two stacks of the same item', () => {
    const h = sim();
    layout(h, [stack('wood', 10), stack('wood', 5)]);
    h.do({ t: 'MoveItem', from: 0, to: 1 });
    expect(player(h).inventory[0]).toBeNull();
    expect(player(h).inventory[1]).toEqual({ item: 'wood', n: 15 });
  });

  it('swaps two different items', () => {
    const h = sim();
    layout(h, [stack('wood', 10), stack('stone', 3)]);
    h.do({ t: 'MoveItem', from: 0, to: 1 });
    expect(player(h).inventory[0]).toEqual({ item: 'stone', n: 3 });
    expect(player(h).inventory[1]).toEqual({ item: 'wood', n: 10 });
  });

  it('refuses a partial move onto a different item instead of guessing', () => {
    const h = sim();
    layout(h, [stack('wood', 10), stack('stone', 3)]);
    h.do({ t: 'MoveItem', from: 0, to: 1, n: 4 });
    expect(h.rejections().map((r) => r.reason)).toEqual(['wrongState']);
    expect(player(h).inventory[0]).toEqual({ item: 'wood', n: 10 });
  });

  it('rejects out-of-bounds and non-integer indices', () => {
    const h = sim();
    layout(h, [stack('wood', 10)]);
    h.do({ t: 'MoveItem', from: 0, to: 999 });
    h.do({ t: 'MoveItem', from: -1, to: 1 });
    h.do({ t: 'MoveItem', from: 0, to: 1, n: 0 });
    expect(h.rejections().map((r) => r.reason)).toEqual(['malformed', 'malformed', 'malformed']);
  });
});

// ---------------------------------------------------------------------------
// Hotbar coherence
// ---------------------------------------------------------------------------

describe('InventorySystem / hotbar coherence', () => {
  it('follows the item on a plain move', () => {
    const h = sim();
    layout(h, [stack('healing_potion', 3)]);
    setHotbar(h, 0, 0);

    h.do({ t: 'MoveItem', from: 0, to: 7 });

    expect(player(h).hotbar[0]).toBe(7);
    expect(player(h).inventory[7]).toEqual({ item: 'healing_potion', n: 3 });
  });

  it('follows both items across a swap', () => {
    const h = sim();
    layout(h, [stack('healing_potion', 3), stack('bread', 2)]);
    setHotbar(h, 0, 0);
    setHotbar(h, 1, 1);

    h.do({ t: 'MoveItem', from: 0, to: 1 });

    expect(player(h).hotbar[0]).toBe(1);
    expect(player(h).hotbar[1]).toBe(0);
    expect(player(h).inventory[1]?.item).toBe('healing_potion');
    expect(player(h).inventory[0]?.item).toBe('bread');
  });

  it('retargets to the destination when the bound stack is merged away', () => {
    const h = sim();
    layout(h, [stack('healing_potion', 3), stack('healing_potion', 4)]);
    setHotbar(h, 0, 0);

    h.do({ t: 'MoveItem', from: 0, to: 1 });

    expect(player(h).hotbar[0]).toBe(1);
    expect(player(h).inventory[1]).toEqual({ item: 'healing_potion', n: 7 });
  });

  it('leaves the reference alone on a split, since the bound stack survives', () => {
    const h = sim();
    layout(h, [stack('healing_potion', 6)]);
    setHotbar(h, 0, 0);

    h.do({ t: 'MoveItem', from: 0, to: 3, n: 2 });

    expect(player(h).hotbar[0]).toBe(0);
    expect(player(h).inventory[0]).toEqual({ item: 'healing_potion', n: 4 });
  });

  it('clears a reference whose slot was emptied by DropItem', () => {
    const h = sim();
    layout(h, [stack('wood', 4)]);
    setHotbar(h, 2, 0);

    h.do({ t: 'DropItem', slot: 0, n: 4 });

    expect(player(h).hotbar[2]).toBeNull();
  });

  it('re-resolves every reference by item after a sort', () => {
    const h = sim();
    // Deliberately unsorted, with a duplicate to be merged.
    layout(h, [stack('stone', 2), null, stack('healing_potion', 1), stack('stone', 3)]);
    setHotbar(h, 0, 2); // the potion
    setHotbar(h, 1, 0); // stone
    setHotbar(h, 3, 9); // an empty slot

    h.do({ t: 'SortInventory' });

    const p = player(h);
    const potionAt = p.inventory.findIndex((s) => s !== null && s.item === 'healing_potion');
    const stoneAt = p.inventory.findIndex((s) => s !== null && s.item === 'stone');
    expect(p.hotbar[0]).toBe(potionAt);
    expect(p.hotbar[1]).toBe(stoneAt);
    expect(p.hotbar[3]).toBeNull();
  });

  it('validates SetHotbar bounds', () => {
    const h = sim();
    h.do({ t: 'SetHotbar', index: 99, invSlot: 0 });
    h.do({ t: 'SetHotbar', index: 0, invSlot: 999 });
    expect(h.rejections().map((r) => r.reason)).toEqual(['malformed', 'malformed']);

    h.clearEvents();
    h.do({ t: 'SetHotbar', index: 1, invSlot: null });
    expect(h.rejections()).toHaveLength(0);
    expect(player(h).hotbar[1]).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Sorting
// ---------------------------------------------------------------------------

describe('InventorySystem / SortInventory', () => {
  it('merges duplicates and is idempotent', () => {
    const h = sim();
    layout(h, [stack('stone', 2), null, stack('wood', 1), stack('stone', 3), stack('wood', 4)]);

    h.do({ t: 'SortInventory' });
    const once = player(h).inventory.map((s) => (s === null ? null : { ...s }));
    h.do({ t: 'SortInventory' });
    const twice = player(h).inventory.map((s) => (s === null ? null : { ...s }));

    expect(twice).toEqual(once);
    const total = once.reduce((sum, s) => sum + (s?.item === 'stone' ? s.n : 0), 0);
    expect(total).toBe(5);
  });

  it('produces the same layout from two different starting arrangements', () => {
    const a = sim();
    const b = sim();
    layout(a, [stack('wood', 5), null, stack('stone', 2)]);
    layout(b, [null, stack('stone', 2), null, stack('wood', 5)]);

    a.do({ t: 'SortInventory' });
    b.do({ t: 'SortInventory' });

    expect(player(a).inventory).toEqual(player(b).inventory);
  });
});

// ---------------------------------------------------------------------------
// Equip / Unequip
// ---------------------------------------------------------------------------

describe('InventorySystem / gear', () => {
  it('round-trips a tool through the gear slot, swapping the old one in', () => {
    const h = sim();
    layout(h, [stack('pickaxe_bone', 1)]);

    h.do({ t: 'Equip', slot: 0 });
    expect(player(h).gear.pickaxe).toBe('pickaxe_bone');
    expect(player(h).inventory[0]).toEqual({ item: 'pickaxe_basic', n: 1 });

    h.do({ t: 'MoveItem', from: 0, to: 1 });
    h.do({ t: 'Unequip', gear: 'pickaxe' });
    expect(player(h).gear.pickaxe).toBeUndefined();
    expect(h.countItem('pickaxe_bone')).toBe(1);
    expect(h.rejections()).toHaveLength(0);
  });

  it('rejects equipping something that is not gear', () => {
    const h = sim();
    layout(h, [stack('stone', 4)]);
    h.do({ t: 'Equip', slot: 0 });
    expect(h.rejections().map((r) => r.reason)).toEqual(['wrongState']);
  });

  it('rejects unequipping an empty gear slot', () => {
    const h = sim();
    h.do({ t: 'Unequip', gear: 'backpack' });
    expect(h.rejections().map((r) => r.reason)).toEqual(['notFound']);
  });

  it('grows the inventory when a backpack is equipped', () => {
    const h = sim();
    layout(h, [stack('backpack_leather', 1)]);
    expect(player(h).inventory).toHaveLength(BASE_INVENTORY_SLOTS);

    h.do({ t: 'Equip', slot: 0 });

    expect(player(h).gear.backpack).toBe('backpack_leather');
    expect(player(h).inventory).toHaveLength(BASE_INVENTORY_SLOTS + 4);
  });

  it('shrinks the inventory again on unequip when the tail is empty', () => {
    const h = sim();
    layout(h, [stack('backpack_leather', 1)]);
    h.do({ t: 'Equip', slot: 0 });

    h.do({ t: 'Unequip', gear: 'backpack' });

    expect(player(h).inventory).toHaveLength(BASE_INVENTORY_SLOTS);
    expect(h.countItem('backpack_leather')).toBe(1);
  });

  it('REJECTS a backpack unequip that would orphan items, losing nothing', () => {
    const h = sim();
    layout(h, [stack('backpack_leather', 1)]);
    h.do({ t: 'Equip', slot: 0 });
    h.store.txn('test:fillTail', () => {
      const p = player(h);
      for (let i = BASE_INVENTORY_SLOTS; i < p.inventory.length; i++) {
        p.inventory[i] = { item: 'mithril_bar', n: 7 };
      }
    });
    h.clearEvents();

    h.do({ t: 'Unequip', gear: 'backpack' });

    expect(h.rejections().map((r) => r.reason)).toEqual(['inventoryFull']);
    expect(player(h).gear.backpack).toBe('backpack_leather');
    expect(player(h).inventory).toHaveLength(BASE_INVENTORY_SLOTS + 4);
    expect(h.countItem('mithril_bar')).toBe(4 * 7);
  });

  it('rejects an unequip with nowhere to put the item', () => {
    const h = sim();
    layout(h, [stack('backpack_leather', 1)]);
    h.do({ t: 'Equip', slot: 0 });
    h.store.txn('test:fillBase', () => {
      const p = player(h);
      for (let i = 0; i < BASE_INVENTORY_SLOTS; i++) p.inventory[i] = { item: 'gold_ore', n: 1 };
      for (let i = BASE_INVENTORY_SLOTS; i < p.inventory.length; i++) p.inventory[i] = null;
    });
    h.clearEvents();

    h.do({ t: 'Unequip', gear: 'backpack' });

    expect(h.rejections().map((r) => r.reason)).toEqual(['inventoryFull']);
    expect(h.countItem('gold_ore')).toBe(BASE_INVENTORY_SLOTS);
  });

  it('REJECTS a backpack downgrade that would orphan items', () => {
    const h = sim();
    layout(h, [stack('backpack_robotic', 1), stack('backpack_leather', 1)]);
    h.do({ t: 'Equip', slot: 0 });
    const big = player(h).inventory.length;
    expect(big).toBe(BASE_INVENTORY_SLOTS + 20);

    h.store.txn('test:fillTail', () => {
      const p = player(h);
      for (let i = BASE_INVENTORY_SLOTS + 4; i < big; i++) p.inventory[i] = { item: 'crystal', n: 2 };
    });
    const held = h.countItem('crystal');
    h.clearEvents();

    // slot 1 holds the smaller backpack; equipping it is a shrink.
    h.do({ t: 'Equip', slot: 1 });

    expect(h.rejections().map((r) => r.reason)).toEqual(['inventoryFull']);
    expect(player(h).gear.backpack).toBe('backpack_robotic');
    expect(h.countItem('crystal')).toBe(held);
  });
});

// ---------------------------------------------------------------------------
// DropItem
// ---------------------------------------------------------------------------

describe('InventorySystem / DropItem', () => {
  it('puts the items on the ground and announces the loss', () => {
    const h = sim();
    layout(h, [stack('wood', 9)]);

    h.do({ t: 'DropItem', slot: 0, n: 4 });

    expect(h.countItem('wood')).toBe(5);
    const drops = Object.values(h.state.world.drops);
    expect(drops).toHaveLength(1);
    expect(drops[0]?.n).toBe(4);
    expect(h.emitted('ItemLost')[0]?.n).toBe(4);
  });

  it('rejects a drop from an empty slot', () => {
    const h = sim();
    h.do({ t: 'DropItem', slot: 3, n: 1 });
    expect(h.rejections().map((r) => r.reason)).toEqual(['notFound']);
  });

  it('refuses world-mutating commands on a non-host peer', () => {
    const h = new SimHarness({ isHost: false, systems: [createInventorySystem] });
    h.giveItem('wood', 4);
    h.do({ t: 'DropItem', slot: 0, n: 1 });
    expect(h.rejections().map((r) => r.reason)).toEqual(['notHost']);
    expect(h.countItem('wood')).toBe(4);
  });
});

// ---------------------------------------------------------------------------
// Containers
// ---------------------------------------------------------------------------

describe('InventorySystem / containers', () => {
  it('deposits into a chest and withdraws back out', () => {
    const h = sim();
    const chest = placeStructure(h, 'storage_chest');
    layout(h, [stack('iron_bar', 12)]);

    h.do({ t: 'Deposit', container: chest, slot: 0, n: 5 });

    expect(h.countItem('iron_bar')).toBe(7);
    expect(h.state.world.structures[chest]?.buffer['iron_bar']).toBe(5);

    h.do({ t: 'Withdraw', container: chest, item: 'iron_bar', n: 5 });

    expect(h.countItem('iron_bar')).toBe(12);
    expect(h.state.world.structures[chest]?.buffer['iron_bar']).toBeUndefined();
  });

  it('rejects a container that is not one, and one out of reach', () => {
    const h = sim();
    const furnace = placeStructure(h, 'furnace');
    const farChest = placeStructure(h, 'storage_chest', 30);
    layout(h, [stack('iron_bar', 4)]);

    h.do({ t: 'Deposit', container: furnace, slot: 0, n: 1 });
    expect(h.rejections().map((r) => r.reason)).toEqual(['wrongState']);

    h.clearEvents();
    h.do({ t: 'Deposit', container: farChest, slot: 0, n: 1 });
    expect(h.rejections().map((r) => r.reason)).toEqual(['outOfRange']);
    expect(h.countItem('iron_bar')).toBe(4);
  });

  it('rejects withdrawing what the container does not hold', () => {
    const h = sim();
    const chest = placeStructure(h, 'storage_chest');
    h.do({ t: 'Withdraw', container: chest, item: 'iron_bar', n: 1 });
    expect(h.rejections().map((r) => r.reason)).toEqual(['insufficientItems']);
  });

  it('rejects a withdrawal with nowhere to put it, leaving the buffer intact', () => {
    const h = sim();
    const chest = placeStructure(h, 'storage_chest');
    h.store.txn('test:stock', (s) => {
      const st = s.world.structures[chest];
      if (st !== undefined) st.buffer['iron_bar'] = 9;
      const p = player(h);
      p.inventory = p.inventory.map(() => ({ item: 'gold_ore', n: 1 }));
    });

    h.do({ t: 'Withdraw', container: chest, item: 'iron_bar', n: 9 });

    expect(h.rejections().map((r) => r.reason)).toEqual(['inventoryFull']);
    expect(h.state.world.structures[chest]?.buffer['iron_bar']).toBe(9);
  });

  it('treats a chest as unlimited, per the structure schema', () => {
    // Absent `bufferCap` means unlimited; a container the player must also
    // manage is not storage. Production stations DO declare a cap.
    expect(STRUCTURES.storage_chest.bufferCap).toBeUndefined();
    expect(STRUCTURES.furnace.bufferCap).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// Consumables
// ---------------------------------------------------------------------------

describe('InventorySystem / UseItem', () => {
  it('heals, consumes one, and emits PlayerHealed', () => {
    const h = sim();
    layout(h, [stack('healing_potion', 3)]);
    h.store.txn('test:hurt', () => {
      player(h).health = 40;
    });

    h.do({ t: 'UseItem', slot: 0 });

    expect(player(h).health).toBeGreaterThan(40);
    expect(h.countItem('healing_potion')).toBe(2);
    expect(h.emitted('PlayerHealed')).toHaveLength(1);
    expect(player(h).stats.potionsDrunk).toBe(1);
  });

  it('restores energy without exceeding the maximum', () => {
    const h = sim();
    layout(h, [stack('bread', 2)]);
    h.store.txn('test:tired', () => {
      player(h).energy = 10;
    });

    h.do({ t: 'UseItem', slot: 0 });

    const p = player(h);
    expect(p.energy).toBeGreaterThan(10);
    expect(p.energy).toBeLessThanOrEqual(p.maxEnergyBase);
  });

  it('applies a buff and announces it', () => {
    const h = sim();
    layout(h, [stack('wisdom_draught', 1)]);

    h.do({ t: 'UseItem', slot: 0 });

    const p = player(h);
    expect(p.buffs).toHaveLength(1);
    expect(p.buffs[0]?.tag).toBe('potion');
    const applied = h.emitted('BuffApplied');
    expect(applied).toHaveLength(1);
    expect(applied[0]?.tag).toBe('potion');
    expect(applied[0]?.ticks).toBeGreaterThan(0);
  });

  it('refreshes a buff of the same tag rather than stacking it', () => {
    const h = sim();
    // Both are `potion`-tagged and both run for the same MEDIUM duration, so a
    // later expiry can only mean the entry was replaced rather than added.
    layout(h, [stack('greedy_mixture', 1), stack('dragon_philtre', 1)]);

    h.do({ t: 'UseItem', slot: 0 });
    const firstExpiry = player(h).buffs[0]?.expiresAt ?? 0;
    h.store.txn('test:clearCooldown', () => {
      player(h).cooldowns = {};
    });
    h.tick(5);
    h.do({ t: 'UseItem', slot: 1 });

    const p = player(h);
    expect(p.buffs).toHaveLength(1);
    expect(p.buffs[0]?.tag).toBe('potion');
    expect(p.buffs[0]?.expiresAt).toBeGreaterThan(firstExpiry);
    // The mods are the second potion's, not a union of both.
    expect(p.buffs[0]?.mods).toEqual(
      CONSUMABLES.dragon_philtre.use.flatMap((e) => (e.e === 'buff' ? [...e.mods] : [])),
    );
  });

  it('keys the cooldown by kind, so a potion does not block eating', () => {
    const h = sim();
    layout(h, [stack('healing_potion', 3), stack('bread', 3)]);
    h.store.txn('test:hurt', () => {
      player(h).health = 10;
      player(h).energy = 10;
    });

    h.do({ t: 'UseItem', slot: 0 });
    h.clearEvents();

    // Same kind: refused.
    h.do({ t: 'UseItem', slot: 0 });
    expect(h.rejections().map((r) => r.reason)).toEqual(['onCooldown']);

    // Different kind: allowed in the very next tick.
    h.clearEvents();
    h.do({ t: 'UseItem', slot: 1 });
    expect(h.rejections()).toHaveLength(0);
    expect(h.countItem('bread')).toBe(2);
  });

  it('lets the cooldown expire', () => {
    const h = sim();
    layout(h, [stack('healing_potion', 3)]);
    h.store.txn('test:hurt', () => {
      player(h).health = 10;
    });

    h.do({ t: 'UseItem', slot: 0 });
    h.tick(CONSUMABLES.healing_potion.cooldownTicks + 1);
    h.clearEvents();
    h.do({ t: 'UseItem', slot: 0 });

    expect(h.rejections()).toHaveLength(0);
    expect(h.countItem('healing_potion')).toBe(1);
  });

  it('rejects using something that is not a consumable', () => {
    const h = sim();
    layout(h, [stack('stone', 5), stack('pickaxe_bone', 1)]);
    h.do({ t: 'UseItem', slot: 0 });
    h.do({ t: 'UseItem', slot: 1 });
    h.do({ t: 'UseItem', slot: 9 });
    expect(h.rejections().map((r) => r.reason)).toEqual(['wrongState', 'wrongState', 'notFound']);
  });

  it('leaves nothing dangling and no NaN in state', () => {
    const h = sim();
    const chest = placeStructure(h, 'storage_chest');
    layout(h, [stack('healing_potion', 2), stack('wood', 30)]);
    h.do({ t: 'UseItem', slot: 0 });
    h.do({ t: 'Deposit', container: chest, slot: 1, n: 10 });
    h.do({ t: 'SortInventory' });
    h.assertSettled();
    h.assertNoNaN();
    expect(asTick(0)).toBe(0);
  });
});
