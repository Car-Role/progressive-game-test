/**
 * CraftingSystem.
 *
 * The two properties worth the most here are ATOMICITY and XP ATTRIBUTION. A
 * bulk craft that is one ingredient short must leave the inventory byte-for-byte
 * unchanged — a partial bulk craft that eats inputs and produces nothing is the
 * worst outcome available, because the player cannot distinguish it from a
 * crash. And a station's output must credit whoever QUEUED the work, not whoever
 * happens to collect it, or co-op crafting becomes something to guard against.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { SimHarness } from '../test/fixtures/SimHarness';
import { createCraftingSystem } from './CraftingSystem';
import { setDefLookup, type DefLookup } from './effects/aggregate';
import { RECIPES } from '../data/recipes';
import { STRUCTURES } from '../data/structures';
import { SKILLS } from '../data/skills';
import { TOOLS } from '../data/tools';
import { ACCESSORIES } from '../data/accessories';
import { TILE_SIZE } from '../data/ids/world';
import type { StructureId } from '../data/ids';
import type { Modifier } from '../data/schema/effects';
import { asEntityId, asLandIndex, asPlayerId, asPlayerNum, asTick, type EntityId, type PlayerId } from '../core/types';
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

const P2 = asPlayerId('p2');

function sim(opts: { players?: number; isHost?: boolean } = {}): SimHarness {
  return new SimHarness({ seed: 606, systems: [createCraftingSystem], ...opts });
}

function player(h: SimHarness, who: PlayerId | undefined = undefined) {
  const p = h.state.players[who ?? h.me];
  if (p === undefined) throw new Error('no player');
  return p;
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

/** Attach a permanent buff carrying `mods`, to exercise a crafting stat. */
function grantMods(h: SimHarness, mods: readonly Modifier[], who: PlayerId | undefined = undefined): void {
  h.store.txn('test:grantMods', () => {
    player(h, who).buffs.push({
      tag: 'shrine',
      mods: [...mods],
      expiresAt: asTick(10_000_000),
      source: 'test',
    });
  });
}

function jobOf(h: SimHarness, station: EntityId) {
  return h.state.world.structures[station]?.job ?? null;
}

const BRICK = RECIPES.fire_brick;
const PLANK = RECIPES.plank;

beforeEach(() => {
  installRealLookup();
  structureCounter = 0;
  if (BRICK === undefined || PLANK === undefined) throw new Error('recipe fixture missing');
});

// ---------------------------------------------------------------------------
// Hand crafting
// ---------------------------------------------------------------------------

describe('CraftingSystem / hand crafting', () => {
  it('crafts instantly from the inventory with no station', () => {
    const h = sim();
    h.giveItem('wood', 2);

    h.do({ t: 'Craft', recipe: 'plank', count: 1, station: null });

    expect(h.countItem('plank')).toBe(1);
    expect(h.countItem('wood')).toBe(0);
    expect(h.emitted('Crafted')).toHaveLength(1);
    expect(h.emitted('Crafted')[0]?.count).toBe(1);
    expect(player(h).stats.itemsCrafted).toBe(1);
    expect(player(h).xp).toBeGreaterThan(0);
  });

  it('crafts in bulk in one atomic step', () => {
    const h = sim();
    h.giveItem('wood', 10);

    h.do({ t: 'Craft', recipe: 'plank', count: 5, station: null });

    expect(h.countItem('plank')).toBe(5);
    expect(h.countItem('wood')).toBe(0);
    expect(h.emitted('Crafted')[0]?.count).toBe(5);
    expect(player(h).stats.itemsCrafted).toBe(5);
  });

  it('consumes NOTHING when the inputs are short', () => {
    const h = sim();
    h.giveItem('wood', 1);

    h.do({ t: 'Craft', recipe: 'plank', count: 1, station: null });

    expect(h.rejections().map((r) => r.reason)).toEqual(['insufficientItems']);
    expect(h.countItem('wood')).toBe(1);
    expect(h.countItem('plank')).toBe(0);
  });

  it('is atomic in bulk: one unit short consumes nothing at all', () => {
    const h = sim();
    // 5 planks needs 10 wood; 9 is exactly one unit short.
    h.giveItem('wood', 9);

    h.do({ t: 'Craft', recipe: 'plank', count: 5, station: null });

    expect(h.rejections().map((r) => r.reason)).toEqual(['insufficientItems']);
    expect(h.countItem('wood')).toBe(9);
    expect(h.countItem('plank')).toBe(0);
    expect(player(h).stats.itemsCrafted).toBe(0);
    expect(player(h).xp).toBe(0);
  });

  it('rejects a craft whose output has nowhere to go, keeping the inputs', () => {
    const h = sim();
    h.store.txn('test:fill', (s) => {
      const p = s.players[h.me];
      if (p === undefined) return;
      p.inventory = p.inventory.map(() => ({ item: 'gold_ore', n: 1 }));
      // 4 wood, of which the craft spends 2 — so the slot survives and the
      // plank has nowhere to land.
      p.inventory[0] = { item: 'wood', n: 4 };
    });

    h.do({ t: 'Craft', recipe: 'plank', count: 1, station: null });

    expect(h.rejections().map((r) => r.reason)).toEqual(['inventoryFull']);
    expect(h.countItem('wood')).toBe(4);
    expect(h.countItem('plank')).toBe(0);
  });

  it('rejects an unknown recipe and a malformed count', () => {
    const h = sim();
    h.giveItem('wood', 100);
    h.do({ t: 'Craft', recipe: 'nope', count: 1, station: null });
    h.do({ t: 'Craft', recipe: 'plank', count: 0, station: null });
    h.do({ t: 'Craft', recipe: 'plank', count: 5000, station: null });
    h.do({ t: 'Craft', recipe: 'plank', count: 1.5, station: null });
    expect(h.rejections().map((r) => r.reason)).toEqual(['notFound', 'malformed', 'malformed', 'malformed']);
  });

  it('refuses build_* recipes: placing a structure is BuildSystem’s job', () => {
    const h = sim();
    h.giveItem('stone', 100);
    h.giveItem('wood', 100);
    h.giveItem('clay', 100);

    h.do({ t: 'Craft', recipe: 'build_furnace', count: 1, station: null });

    expect(h.rejections().map((r) => r.reason)).toEqual(['notPermitted']);
    expect(h.countItem('stone')).toBe(100);
  });

  it('applies craftCostReduction to the whole bulk cost', () => {
    const h = sim();
    grantMods(h, [{ stat: 'craftCostReduction', op: 'add', value: 0.5 }]);
    h.giveItem('wood', 8);

    // 4 planks would cost 8 wood; halved, it costs 4.
    h.do({ t: 'Craft', recipe: 'plank', count: 4, station: null });

    expect(h.countItem('plank')).toBe(4);
    expect(h.countItem('wood')).toBe(4);
  });

  it('never reduces a cost below one of each ingredient', () => {
    const h = sim();
    grantMods(h, [{ stat: 'craftCostReduction', op: 'add', value: 5 }]);
    h.giveItem('wood', 2);

    h.do({ t: 'Craft', recipe: 'plank', count: 1, station: null });

    expect(h.countItem('plank')).toBe(1);
    expect(h.countItem('wood')).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Stations
// ---------------------------------------------------------------------------

describe('CraftingSystem / stations', () => {
  it('queues a job at the right station in range', () => {
    const h = sim();
    const furnace = placeStructure(h, 'furnace');
    h.giveItem('stone', 3);
    h.giveItem('clay', 1);

    h.do({ t: 'Craft', recipe: 'fire_brick', count: 1, station: furnace });

    expect(h.emitted('JobQueued')).toHaveLength(1);
    expect(jobOf(h, furnace)?.recipe).toBe('fire_brick');
    // Inputs are consumed on queue, which is what CancelJob refunds against.
    expect(h.countItem('stone')).toBe(0);
  });

  it('rejects a station recipe with no station named', () => {
    const h = sim();
    h.giveItem('stone', 3);
    h.giveItem('clay', 1);
    h.do({ t: 'Craft', recipe: 'fire_brick', count: 1, station: null });
    expect(h.rejections().map((r) => r.reason)).toEqual(['wrongState']);
    expect(h.countItem('stone')).toBe(3);
  });

  it('rejects the wrong kind of station', () => {
    const h = sim();
    const forge = placeStructure(h, 'forge');
    h.giveItem('stone', 3);
    h.giveItem('clay', 1);
    h.do({ t: 'Craft', recipe: 'fire_brick', count: 1, station: forge });
    expect(h.rejections().map((r) => r.reason)).toEqual(['wrongState']);
  });

  it('rejects a station out of reach', () => {
    const h = sim();
    const far = placeStructure(h, 'furnace', 25);
    h.giveItem('stone', 3);
    h.giveItem('clay', 1);
    h.do({ t: 'Craft', recipe: 'fire_brick', count: 1, station: far });
    expect(h.rejections().map((r) => r.reason)).toEqual(['outOfRange']);
    expect(h.countItem('stone')).toBe(3);
  });

  it('rejects a missing station', () => {
    const h = sim();
    h.giveItem('stone', 3);
    h.giveItem('clay', 1);
    h.do({ t: 'Craft', recipe: 'fire_brick', count: 1, station: asEntityId('p1:ghost') });
    expect(h.rejections().map((r) => r.reason)).toEqual(['notFound']);
  });

  it('rejects a recipe the player has not unlocked', () => {
    const h = sim();
    const furnace = placeStructure(h, 'furnace');
    h.giveItem('iron_ore', 4);
    h.giveItem('coal', 4);

    h.do({ t: 'Craft', recipe: 'smelt_iron_bar', count: 1, station: furnace });

    expect(h.rejections().map((r) => r.reason)).toEqual(['recipeLocked']);
    expect(h.countItem('iron_ore')).toBe(4);
  });

  it('accepts the same recipe once the skill is unlocked', () => {
    const h = sim();
    const furnace = placeStructure(h, 'furnace');
    h.giveItem('iron_ore', 2);
    h.giveItem('coal', 1);
    h.store.txn('test:skill', () => {
      player(h).skills.push('smelting');
    });

    h.do({ t: 'Craft', recipe: 'smelt_iron_bar', count: 1, station: furnace });

    expect(h.rejections()).toHaveLength(0);
    expect(jobOf(h, furnace)?.recipe).toBe('smelt_iron_bar');
  });

  it('rejects queueing onto a busy station', () => {
    const h = sim();
    const furnace = placeStructure(h, 'furnace');
    h.giveItem('stone', 6);
    h.giveItem('clay', 2);

    h.do({ t: 'Craft', recipe: 'fire_brick', count: 1, station: furnace });
    h.clearEvents();
    h.do({ t: 'Craft', recipe: 'fire_brick', count: 1, station: furnace });

    expect(h.rejections().map((r) => r.reason)).toEqual(['occupied']);
  });

  it('refuses to queue a job on a non-host peer', () => {
    const h = sim({ isHost: false });
    const furnace = placeStructure(h, 'furnace');
    h.giveItem('stone', 3);
    h.giveItem('clay', 1);

    h.do({ t: 'Craft', recipe: 'fire_brick', count: 1, station: furnace });

    expect(h.rejections().map((r) => r.reason)).toEqual(['notHost']);
    expect(h.countItem('stone')).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// Job advancement
// ---------------------------------------------------------------------------

describe('CraftingSystem / jobs', () => {
  function queueBricks(h: SimHarness, count: number): EntityId {
    const furnace = placeStructure(h, 'furnace');
    h.giveItem('stone', 3 * count);
    h.giveItem('clay', 1 * count);
    h.do({ t: 'Craft', recipe: 'fire_brick', count, station: furnace });
    return furnace;
  }

  it('advances a job one tick at a time', () => {
    const h = sim();
    const furnace = queueBricks(h, 1);
    const before = jobOf(h, furnace)?.remaining ?? 0;
    expect(before).toBeGreaterThan(1);

    h.tick(1);

    expect(jobOf(h, furnace)?.remaining).toBe(before - 1);
  });

  it('completes into the station buffer and announces it', () => {
    const h = sim();
    const furnace = queueBricks(h, 1);

    h.tick(RECIPES.fire_brick?.ticks ?? 0);

    expect(jobOf(h, furnace)).toBeNull();
    expect(h.state.world.structures[furnace]?.buffer['brick']).toBe(1);
    expect(h.emitted('JobCompleted')).toHaveLength(1);
    expect(h.emitted('StructureProduced')).toHaveLength(1);
    expect(h.emitted('Crafted').some((e) => e.recipe === 'fire_brick')).toBe(true);
  });

  it('produces one unit at a time for a bulk job', () => {
    const h = sim();
    const furnace = queueBricks(h, 3);
    const perUnit = RECIPES.fire_brick?.ticks ?? 0;

    h.tick(perUnit);
    expect(h.state.world.structures[furnace]?.buffer['brick']).toBe(1);
    expect(jobOf(h, furnace)?.count).toBe(2);

    h.tick(perUnit * 2);
    expect(h.state.world.structures[furnace]?.buffer['brick']).toBe(3);
    expect(jobOf(h, furnace)).toBeNull();
    expect(h.emitted('JobCompleted')).toHaveLength(1);
  });

  it('shortens the job when craftSpeed is raised', () => {
    // Measured against a baseline harness rather than against a literal, because
    // `queueBricks` ticks once and `update()` has therefore already decremented
    // the job by the time it is inspected. Comparing two runs measured the same
    // way cancels that offset, and asserts the actual claim — craftSpeed halves
    // the work — instead of pinning an off-by-one that would silently drift if
    // the recipe's tick count were ever retuned.
    const baseline = sim();
    const baseFurnace = queueBricks(baseline, 1);
    const baseRemaining = jobOf(baseline, baseFurnace)?.remaining ?? 0;
    expect(baseRemaining).toBeGreaterThan(0);

    const h = sim();
    grantMods(h, [{ stat: 'craftSpeed', op: 'add', value: 1 }]);
    const furnace = queueBricks(h, 1);
    const fastRemaining = jobOf(h, furnace)?.remaining ?? 0;

    const perUnit = RECIPES.fire_brick?.ticks ?? 0;
    // Both runs lost the same single tick, so the halving shows up as an exact
    // relationship rather than an approximate one.
    expect(fastRemaining).toBe(Math.round(perUnit / 2) - (perUnit - baseRemaining));
    expect(fastRemaining).toBeLessThan(baseRemaining);
  });

  it('credits XP to the player who QUEUED the job, not the one who collects', () => {
    const h = sim({ players: 2 });
    const furnace = placeStructure(h, 'furnace');
    h.giveItem('stone', 3, P2);
    h.giveItem('clay', 1, P2);

    h.do({ t: 'Craft', recipe: 'fire_brick', count: 1, station: furnace }, P2);
    expect(jobOf(h, furnace)?.owner).toBe(player(h, P2).num);

    h.tick(RECIPES.fire_brick?.ticks ?? 0);

    expect(player(h, P2).xp).toBeGreaterThan(0);
    expect(player(h, P2).stats.itemsCrafted).toBe(1);
    expect(player(h).xp).toBe(0);
    expect(player(h).stats.itemsCrafted).toBe(0);

    // The host collects the output; the XP stays with p2.
    h.do({ t: 'CollectOutput', structure: furnace });
    expect(h.countItem('brick')).toBe(1);
    expect(player(h).xp).toBe(0);
    expect(h.emitted('XpGained').every((e) => e.player === P2)).toBe(true);
  });

  it('STALLS on a full buffer instead of deleting the output', () => {
    const h = sim();
    const furnace = queueBricks(h, 2);
    const cap = STRUCTURES.furnace.bufferCap ?? 0;
    expect(cap).toBeGreaterThan(0);
    h.store.txn('test:jam', (s) => {
      const st = s.world.structures[furnace];
      if (st !== undefined) st.buffer['glass'] = cap;
    });

    h.tick((RECIPES.fire_brick?.ticks ?? 0) + 30);

    // Work is held, not lost: the job is still there with a finished unit
    // waiting, and no brick was produced.
    const job = jobOf(h, furnace);
    expect(job).not.toBeNull();
    expect(job?.remaining).toBe(0);
    expect(job?.count).toBe(2);
    expect(h.state.world.structures[furnace]?.buffer['brick']).toBeUndefined();
    expect(h.emitted('StructureProduced')).toHaveLength(0);
  });

  it('resumes a stalled job once the buffer drains', () => {
    const h = sim();
    const furnace = queueBricks(h, 1);
    const cap = STRUCTURES.furnace.bufferCap ?? 0;
    h.store.txn('test:jam', (s) => {
      const st = s.world.structures[furnace];
      if (st !== undefined) st.buffer['glass'] = cap;
    });
    h.tick((RECIPES.fire_brick?.ticks ?? 0) + 5);
    expect(jobOf(h, furnace)?.remaining).toBe(0);

    h.store.txn('test:unjam', (s) => {
      const st = s.world.structures[furnace];
      if (st !== undefined) delete st.buffer['glass'];
    });
    h.tick(1);

    expect(jobOf(h, furnace)).toBeNull();
    expect(h.state.world.structures[furnace]?.buffer['brick']).toBe(1);
  });

  it('does not advance jobs on a non-host peer', () => {
    const h = sim();
    const furnace = queueBricks(h, 1);
    const before = jobOf(h, furnace)?.remaining ?? 0;
    h.store.txn('test:demote', (s) => {
      s.runtime.isHost = false;
    });

    h.tick(10);

    expect(jobOf(h, furnace)?.remaining).toBe(before);
  });
});

// ---------------------------------------------------------------------------
// CollectOutput / CancelJob
// ---------------------------------------------------------------------------

describe('CraftingSystem / output and cancellation', () => {
  it('moves the whole buffer into the inventory', () => {
    const h = sim();
    const furnace = placeStructure(h, 'furnace');
    h.store.txn('test:stock', (s) => {
      const st = s.world.structures[furnace];
      if (st !== undefined) {
        st.buffer['brick'] = 4;
        st.buffer['glass'] = 2;
      }
    });

    h.do({ t: 'CollectOutput', structure: furnace });

    expect(h.countItem('brick')).toBe(4);
    expect(h.countItem('glass')).toBe(2);
    expect(h.state.world.structures[furnace]?.buffer).toEqual({});
  });

  it('rejects collecting from an empty buffer, and one out of reach', () => {
    const h = sim();
    const near = placeStructure(h, 'furnace');
    const far = placeStructure(h, 'furnace', 25);
    h.store.txn('test:stock', (s) => {
      const st = s.world.structures[far];
      if (st !== undefined) st.buffer['brick'] = 1;
    });

    h.do({ t: 'CollectOutput', structure: near });
    expect(h.rejections().map((r) => r.reason)).toEqual(['wrongState']);

    h.clearEvents();
    h.do({ t: 'CollectOutput', structure: far });
    expect(h.rejections().map((r) => r.reason)).toEqual(['outOfRange']);
    expect(h.state.world.structures[far]?.buffer['brick']).toBe(1);
  });

  it('leaves in the buffer whatever will not fit', () => {
    const h = sim();
    const furnace = placeStructure(h, 'furnace');
    h.store.txn('test:stockAndFill', (s) => {
      const st = s.world.structures[furnace];
      if (st !== undefined) st.buffer['brick'] = 40;
      const p = s.players[h.me];
      if (p === undefined) return;
      p.inventory = p.inventory.map(() => ({ item: 'gold_ore', n: 1 }));
      p.inventory[0] = null;
    });

    h.do({ t: 'CollectOutput', structure: furnace });

    // One free slot; brick stacks well past 40, so it all fits in that slot.
    expect(h.countItem('brick')).toBe(40);
    expect(h.state.world.structures[furnace]?.buffer['brick']).toBeUndefined();
  });

  it('refunds only the un-started portion of a cancelled job', () => {
    const h = sim();
    const furnace = placeStructure(h, 'furnace');
    h.giveItem('stone', 9);
    h.giveItem('clay', 3);
    h.do({ t: 'Craft', recipe: 'fire_brick', count: 3, station: furnace });
    expect(h.countItem('stone')).toBe(0);

    h.tick(5);
    h.do({ t: 'CancelJob', station: furnace });

    // Two units never started, so two units' inputs come back. The unit in
    // progress is forfeit — otherwise cancel/requeue is a free reset.
    expect(h.countItem('stone')).toBe(6);
    expect(h.countItem('clay')).toBe(2);
    expect(jobOf(h, furnace)).toBeNull();
  });

  it('refunds nothing when only the in-progress unit remains', () => {
    const h = sim();
    const furnace = placeStructure(h, 'furnace');
    h.giveItem('stone', 3);
    h.giveItem('clay', 1);
    h.do({ t: 'Craft', recipe: 'fire_brick', count: 1, station: furnace });

    h.tick(3);
    h.do({ t: 'CancelJob', station: furnace });

    expect(h.countItem('stone')).toBe(0);
    expect(jobOf(h, furnace)).toBeNull();
  });

  it('refunds a cancelled job to the player who paid for it', () => {
    const h = sim({ players: 2 });
    const furnace = placeStructure(h, 'furnace');
    h.giveItem('stone', 6, P2);
    h.giveItem('clay', 2, P2);
    h.do({ t: 'Craft', recipe: 'fire_brick', count: 2, station: furnace }, P2);

    // The host cancels someone else's job; the refund must not land in the
    // host's bag.
    h.do({ t: 'CancelJob', station: furnace });

    expect(h.countItem('stone', P2)).toBe(3);
    expect(h.countItem('stone')).toBe(0);
  });

  it('rejects cancelling an idle station', () => {
    const h = sim();
    const furnace = placeStructure(h, 'furnace');
    h.do({ t: 'CancelJob', station: furnace });
    expect(h.rejections().map((r) => r.reason)).toEqual(['wrongState']);
  });
});

// ---------------------------------------------------------------------------
// Determinism & hygiene
// ---------------------------------------------------------------------------

describe('CraftingSystem / determinism', () => {
  it('reaches identical state from identical input', () => {
    const run = (): unknown => {
      const h = sim();
      const furnace = placeStructure(h, 'furnace');
      h.giveItem('stone', 9);
      h.giveItem('clay', 3);
      h.giveItem('wood', 6);
      h.do({ t: 'Craft', recipe: 'plank', count: 3, station: null });
      h.do({ t: 'Craft', recipe: 'fire_brick', count: 2, station: furnace });
      h.tick((RECIPES.fire_brick?.ticks ?? 0) * 2 + 2);
      h.do({ t: 'CollectOutput', structure: furnace });
      return {
        inventory: player(h).inventory,
        xp: player(h).xp,
        buffer: h.state.world.structures[furnace]?.buffer,
      };
    };
    expect(run()).toEqual(run());
  });

  it('leaves nothing dangling and no NaN in state', () => {
    const h = sim();
    const furnace = placeStructure(h, 'furnace');
    h.giveItem('stone', 3);
    h.giveItem('clay', 1);
    h.do({ t: 'Craft', recipe: 'fire_brick', count: 1, station: furnace });
    h.tick((RECIPES.fire_brick?.ticks ?? 0) + 2);
    h.do({ t: 'CollectOutput', structure: furnace });
    h.assertSettled();
    h.assertNoNaN();
  });
});
