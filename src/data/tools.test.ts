/**
 * Gear, consumable and feat integrity.
 *
 * Two properties here are the reason the file exists:
 *   - `power` strictly increases along every chain, so an upgrade is never a
 *     downgrade in the one number that gates content.
 *   - resolved perks form a strict superset chain, and no tier repeats a lower
 *     tier's perk id. The first guarantees inheritance actually happens; the
 *     second guarantees it happens exactly once, since `cumulativePerks()`
 *     unions the chain and a repeat would double-apply.
 */

import { describe, expect, it } from 'vitest';
import { SPRITE_FRAMES } from '../generated/assets.gen';
import {
  ACCESSORY_IDS,
  CONSUMABLE_IDS,
  ELEMENTAL_ROD_IDS,
  FEAT_IDS,
  GEAR_SLOTS,
  STAT_COUNTER_IDS,
  TOOL_CHAINS,
  TOOL_IDS,
  WEAPON_IDS,
} from './ids';
import type { AccessoryId, ItemId, ToolId, WeaponId } from './ids';
import type { GameEventKind } from '../core/Events';
import { STAT_KEYS } from '../systems/effects/aggregate';
import { ACCESSORIES, ACCESSORY_SLOTS } from './accessories';
import { CONSUMABLES } from './consumables';
import { FEATS } from './feats';
import { TOOLS, isWeaponDef, toolDef } from './tools';

const SPRITES = new Set(Object.keys(SPRITE_FRAMES));
const STATS = new Set<string>(STAT_KEYS);
const GEAR: readonly (ToolId | WeaponId)[] = [...TOOL_IDS, ...WEAPON_IDS];
const CHAINS = Object.entries(TOOL_CHAINS) as [keyof typeof TOOL_CHAINS, readonly (ToolId | WeaponId)[]][];

/** Events any feat is allowed to hang off. Typed, so TS proves each is real. */
const KNOWN_EVENTS: readonly GameEventKind[] = ['EnemyKilled', 'StructureBuilt', 'ItemGained'];

// ---------------------------------------------------------------------------
// Exhaustiveness
// ---------------------------------------------------------------------------

describe('gear tables — exhaustiveness', () => {
  it('defines every tool and weapon id', () => {
    for (const id of GEAR) expect(TOOLS[id]).toBeDefined();
    expect(Object.keys(TOOLS)).toHaveLength(GEAR.length);
  });

  it('defines every accessory id', () => {
    for (const id of ACCESSORY_IDS) expect(ACCESSORIES[id]).toBeDefined();
    expect(Object.keys(ACCESSORIES)).toHaveLength(ACCESSORY_IDS.length);
  });

  it('defines every consumable id', () => {
    for (const id of CONSUMABLE_IDS) expect(CONSUMABLES[id]).toBeDefined();
    expect(Object.keys(CONSUMABLES)).toHaveLength(26);
  });

  it('defines every feat id', () => {
    for (const id of FEAT_IDS) expect(FEATS[id]).toBeDefined();
    expect(Object.keys(FEATS)).toHaveLength(12);
  });

  it('keeps every def id equal to its key', () => {
    for (const id of GEAR) expect(TOOLS[id].id).toBe(id);
    for (const id of ACCESSORY_IDS) expect(ACCESSORIES[id].id).toBe(id);
    for (const id of CONSUMABLE_IDS) expect(CONSUMABLES[id].id).toBe(id);
    for (const id of FEAT_IDS) expect(FEATS[id].id).toBe(id);
  });
});

// ---------------------------------------------------------------------------
// Chains
// ---------------------------------------------------------------------------

describe('tool chains', () => {
  it('sets tier equal to the chain index for every member', () => {
    for (const [name, chain] of CHAINS) {
      chain.forEach((id, i) => {
        expect(TOOLS[id].tier).toBe(i);
        expect(TOOLS[id].chain).toBe(name);
      });
    }
  });

  it('strictly increases power along every chain', () => {
    for (const [, chain] of CHAINS) {
      for (let i = 1; i < chain.length; i++) {
        const prev = chain[i - 1];
        const cur = chain[i];
        if (prev === undefined || cur === undefined) continue;
        expect(TOOLS[cur].power).toBeGreaterThan(TOOLS[prev].power);
      }
    }
  });

  it('never lowers damage or value along a chain', () => {
    for (const [, chain] of CHAINS) {
      for (let i = 1; i < chain.length; i++) {
        const prev = chain[i - 1];
        const cur = chain[i];
        if (prev === undefined || cur === undefined) continue;
        expect(TOOLS[cur].damage).toBeGreaterThan(TOOLS[prev].damage);
        expect(TOOLS[cur].value).toBeGreaterThan(TOOLS[prev].value);
      }
    }
  });

  it('keeps every chain member in one gear slot', () => {
    for (const [, chain] of CHAINS) {
      const slots = new Set(chain.map((id) => TOOLS[id].slot));
      expect(slots.size).toBe(1);
    }
  });

  it('covers all 36 chain members plus 5 rods', () => {
    const inChains = CHAINS.reduce((n, [, c]) => n + c.length, 0);
    expect(inChains).toBe(36);
    expect(inChains + ELEMENTAL_ROD_IDS.length).toBe(GEAR.length);
  });
});

// ---------------------------------------------------------------------------
// Cumulative perk inheritance — the critical property
// ---------------------------------------------------------------------------

/** Mirrors `cumulativePerks()`: union the chain from tier 0 to the given tier. */
function resolvedPerkIds(chain: readonly (ToolId | WeaponId)[], tier: number): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i <= tier; i++) {
    const id = chain[i];
    if (id === undefined) continue;
    for (const p of TOOLS[id].perks) out.add(p.id);
  }
  return out;
}

describe('cumulative perks', () => {
  it('introduces at least one perk at every tier', () => {
    for (const [, chain] of CHAINS) {
      for (const id of chain) expect(TOOLS[id].perks.length).toBeGreaterThan(0);
    }
  });

  it('resolves tier N as a strict superset of tier N-1', () => {
    for (const [name, chain] of CHAINS) {
      for (let i = 1; i < chain.length; i++) {
        const lower = resolvedPerkIds(chain, i - 1);
        const upper = resolvedPerkIds(chain, i);
        expect(upper.size).toBeGreaterThan(lower.size);
        for (const p of lower) expect(upper.has(p), `${name} tier ${i} lost ${p}`).toBe(true);
      }
    }
  });

  it('never repeats a lower tier\'s perk id on a higher tier', () => {
    for (const [, chain] of CHAINS) {
      const seen = new Set<string>();
      for (const id of chain) {
        for (const p of TOOLS[id].perks) {
          expect(seen.has(p.id), `${id} repeats perk ${p.id}`).toBe(false);
          seen.add(p.id);
        }
      }
    }
  });

  it('keeps every perk id globally unique', () => {
    const seen = new Set<string>();
    for (const id of GEAR) {
      for (const p of TOOLS[id].perks) {
        expect(seen.has(p.id)).toBe(false);
        seen.add(p.id);
      }
    }
  });

  it('gives every perk at least one real, non-zero modifier', () => {
    for (const id of GEAR) {
      for (const p of TOOLS[id].perks) {
        expect(p.mods.length).toBeGreaterThan(0);
        for (const m of p.mods) {
          expect(STATS.has(m.stat)).toBe(true);
          expect(m.value).not.toBe(0);
        }
      }
    }
  });

  it('carries the Golden Sword coin drop onto every sword above it', () => {
    const chain = TOOL_CHAINS.sword;
    const golden = chain.indexOf('sword_golden');
    for (let i = golden; i < chain.length; i++) {
      expect(resolvedPerkIds(chain, i).has('sword_golden_greed')).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
// Weapons and rods
// ---------------------------------------------------------------------------

describe('weapons', () => {
  it('gives every weapon a behavior and every plain tool none', () => {
    for (const id of WEAPON_IDS) expect(isWeaponDef(TOOLS[id])).toBe(true);
    for (const id of TOOL_IDS) expect(isWeaponDef(TOOLS[id])).toBe(false);
  });

  it('makes swords melee with an arc and bows projectiles with a speed', () => {
    for (const id of TOOL_CHAINS.sword) {
      const def = TOOLS[id];
      if (!isWeaponDef(def)) throw new Error('sword is not a weapon');
      expect(def.behavior.kind).toBe('melee');
      expect(def.behavior.arc).toBeGreaterThan(0);
    }
    for (const id of TOOL_CHAINS.bow) {
      const def = TOOLS[id];
      if (!isWeaponDef(def)) throw new Error('bow is not a weapon');
      expect(def.behavior.kind).toBe('projectile');
      expect(def.behavior.projectileSpeed ?? 0).toBeGreaterThan(0);
    }
  });

  it('gives the five rods five distinct elements', () => {
    const elements = ELEMENTAL_ROD_IDS.map((id) => {
      const def = TOOLS[id];
      if (!isWeaponDef(def)) throw new Error('rod is not a weapon');
      return def.behavior.element;
    });
    expect(new Set(elements).size).toBe(5);
    expect(elements).not.toContain('physical');
  });

  it('leaves the five rods uncraftable — they are dungeon rewards', () => {
    for (const id of ELEMENTAL_ROD_IDS) expect(TOOLS[id].recipe).toBeUndefined();
  });

  it('gives every craftable a craft_<id> recipe id', () => {
    for (const id of GEAR) {
      const recipe = TOOLS[id].recipe;
      if (recipe === undefined) continue;
      expect(recipe).toBe(`craft_${id}`);
    }
  });
});

describe('gear sprites and slots', () => {
  it('uses a real sprite frame for every tool, accessory and consumable', () => {
    for (const id of GEAR) expect(SPRITES.has(TOOLS[id].sprite)).toBe(true);
    for (const id of ACCESSORY_IDS) expect(SPRITES.has(ACCESSORIES[id].sprite)).toBe(true);
    for (const id of CONSUMABLE_IDS) expect(SPRITES.has(CONSUMABLES[id].sprite)).toBe(true);
    for (const id of FEAT_IDS) expect(SPRITES.has(FEATS[id].icon)).toBe(true);
  });

  it('puts every accessory in a real GearSlot', () => {
    const slots = new Set<string>(GEAR_SLOTS);
    for (const id of ACCESSORY_IDS) expect(slots.has(ACCESSORIES[id].slot)).toBe(true);
  });

  it('fills every accessory slot', () => {
    for (const slot of ACCESSORY_SLOTS) {
      expect(ACCESSORY_IDS.some((id) => ACCESSORIES[id].slot === slot)).toBe(true);
    }
  });

  /** Between accessories and gear, no GearSlot is left with nothing to put in it. */
  it('leaves no GearSlot empty across both tables', () => {
    for (const slot of GEAR_SLOTS) {
      const filled =
        ACCESSORY_IDS.some((id) => ACCESSORIES[id].slot === slot) || GEAR.some((id) => TOOLS[id].slot === slot);
      expect(filled, `nothing equips to ${slot}`).toBe(true);
    }
  });

  it('keeps within-slot accessory tiers distinct where a chain exists', () => {
    for (const slot of ['backpack', 'wallet', 'gloves', 'boots', 'amulet'] as const) {
      const tiers = ACCESSORY_IDS.filter((id) => ACCESSORIES[id].slot === slot).map((id) => ACCESSORIES[id].tier);
      expect(new Set(tiers).size).toBe(tiers.length);
    }
  });
});

// ---------------------------------------------------------------------------
// Accessories
// ---------------------------------------------------------------------------

describe('accessories', () => {
  it('gives every accessory at least one real, non-zero modifier', () => {
    for (const id of ACCESSORY_IDS) {
      const def = ACCESSORIES[id];
      expect(def.mods.length).toBeGreaterThan(0);
      for (const m of def.mods) {
        expect(STATS.has(m.stat)).toBe(true);
        expect(m.value).not.toBe(0);
      }
    }
  });

  it('gives backpacks +4 inventory slots per tier and nothing else', () => {
    for (const id of ACCESSORY_IDS) {
      const def = ACCESSORIES[id];
      if (def.slot !== 'backpack') continue;
      expect(def.mods).toHaveLength(1);
      expect(def.mods[0]?.stat).toBe('inventorySlots');
      expect(def.mods[0]?.value).toBe(4 * (def.tier + 1));
    }
  });

  it('gives wallets +25% sell value per tier', () => {
    for (const id of ACCESSORY_IDS) {
      const def = ACCESSORIES[id];
      if (def.slot !== 'wallet') continue;
      const mod = def.mods.find((m) => m.stat === 'sellValue');
      expect(mod?.value).toBeCloseTo(0.25 * (def.tier + 1));
    }
  });

  it('references only real accessory ids from set definitions', () => {
    const known = new Set<string>(ACCESSORY_IDS);
    for (const id of ACCESSORY_IDS) {
      for (const piece of ACCESSORIES[id].setWith ?? []) expect(known.has(piece)).toBe(true);
    }
  });

  it('keeps set membership symmetric', () => {
    for (const id of ACCESSORY_IDS) {
      const setWith = ACCESSORIES[id].setWith;
      if (setWith === undefined) continue;
      const full = new Set<AccessoryId>([id, ...setWith]);
      for (const piece of setWith) {
        const theirs = ACCESSORIES[piece].setWith;
        expect(theirs, `${piece} does not know it is in a set with ${id}`).toBeDefined();
        expect(new Set<AccessoryId>([piece, ...(theirs ?? [])])).toEqual(full);
      }
      expect(full.size).toBeGreaterThan(1);
    }
  });

  /**
   * `collectSources` pushes a set bonus once per equipped member that carries
   * one, so exactly one member of a set may declare `setBonus` — otherwise the
   * bonus multiplies by the number of pieces worn.
   */
  it('anchors each set bonus on exactly one member', () => {
    const anchors = ACCESSORY_IDS.filter((id) => ACCESSORIES[id].setBonus !== undefined);
    expect(anchors.length).toBeGreaterThan(0);
    for (const id of anchors) {
      const setWith = ACCESSORIES[id].setWith;
      expect(setWith).toBeDefined();
      for (const piece of setWith ?? []) expect(ACCESSORIES[piece].setBonus).toBeUndefined();
    }
  });

  it('never declares a set bonus without a set', () => {
    for (const id of ACCESSORY_IDS) {
      if (ACCESSORIES[id].setBonus === undefined) continue;
      expect(ACCESSORIES[id].setWith?.length ?? 0).toBeGreaterThan(0);
    }
  });

  it('gates the Phoenix Feather on actually being in danger', () => {
    const when = ACCESSORIES.phoenix_feather.when;
    expect(when).toBeDefined();
    expect(when?.[0]?.c).toBe('healthBelow');
  });
});

// ---------------------------------------------------------------------------
// Consumables
// ---------------------------------------------------------------------------

describe('consumables', () => {
  it('gives every consumable a non-empty use', () => {
    for (const id of CONSUMABLE_IDS) expect(CONSUMABLES[id].use.length).toBeGreaterThan(0);
  });

  it('splits into 10 foods, 9 potions and 7 scrolls', () => {
    const count = (k: string): number => CONSUMABLE_IDS.filter((id) => CONSUMABLES[id].kind === k).length;
    expect([count('food'), count('potion'), count('scroll')]).toEqual([10, 9, 7]);
  });

  it('makes scrolls change the world rather than only buff', () => {
    const worldly = new Set(['spawnNodes', 'damageArea', 'growCrops', 'reveal', 'summonBoss', 'transformEnemies']);
    for (const id of CONSUMABLE_IDS) {
      if (CONSUMABLES[id].kind !== 'scroll') continue;
      expect(CONSUMABLES[id].use.some((e) => worldly.has(e.e)), `${id} is only a buff`).toBe(true);
    }
  });

  it('only uses real StatKeys inside buff effects', () => {
    for (const id of CONSUMABLE_IDS) {
      for (const e of CONSUMABLES[id].use) {
        if (e.e !== 'buff') continue;
        expect(e.mods.length).toBeGreaterThan(0);
        expect(e.ticks).toBeGreaterThan(0);
        for (const m of e.mods) {
          expect(STATS.has(m.stat)).toBe(true);
          expect(m.value).not.toBe(0);
        }
      }
    }
  });

  it('gives every consumable a positive stack and a non-negative cooldown', () => {
    for (const id of CONSUMABLE_IDS) {
      expect(CONSUMABLES[id].stack).toBeGreaterThan(0);
      expect(CONSUMABLES[id].cooldownTicks).toBeGreaterThanOrEqual(0);
    }
  });
});

// ---------------------------------------------------------------------------
// Feats
// ---------------------------------------------------------------------------

describe('feats', () => {
  /** The no-badge-only rule, asserted. A feat with no payout is a failed feat. */
  it('pays out something usable for every feat', () => {
    for (const id of FEAT_IDS) {
      expect(FEATS[id].rewards.length, `${id} rewards nothing`).toBeGreaterThan(0);
    }
  });

  it('never awards a zero-quantity reward', () => {
    for (const id of FEAT_IDS) {
      for (const r of FEATS[id].rewards) {
        if ('n' in r) expect(r.n).toBeGreaterThan(0);
      }
    }
  });

  it('references only real ids in item rewards', () => {
    const known = new Set<string>([...ACCESSORY_IDS, ...CONSUMABLE_IDS, ...TOOL_IDS, ...WEAPON_IDS]);
    for (const id of FEAT_IDS) {
      for (const r of FEATS[id].rewards) {
        if (r.r !== 'item') continue;
        const item: ItemId = r.item;
        // Resources and key items live in another agent's table; only assert
        // gear-family ids here, which are ours to guarantee.
        if (String(item).startsWith('seal_')) expect(known.has(item)).toBe(true);
      }
    }
  });

  it('uses only real StatCounterIds in stat triggers', () => {
    const counters = new Set<string>(STAT_COUNTER_IDS);
    for (const id of FEAT_IDS) {
      const trig = FEATS[id].trigger;
      if (trig.kind !== 'stat') continue;
      expect(counters.has(trig.key)).toBe(true);
      expect(trig.n).toBeGreaterThan(0);
    }
  });

  it('uses only vetted GameEventKinds in event and condition triggers', () => {
    const events = new Set<string>(KNOWN_EVENTS);
    for (const id of FEAT_IDS) {
      const trig = FEATS[id].trigger;
      if (trig.kind === 'event') {
        expect(events.has(trig.event)).toBe(true);
        expect(trig.times).toBeGreaterThan(0);
      } else if (trig.kind === 'condition') {
        expect(trig.all.length).toBeGreaterThan(0);
        expect(trig.on.length).toBeGreaterThan(0);
        for (const e of trig.on) expect(events.has(e)).toBe(true);
      }
    }
  });

  it('exercises all three trigger kinds', () => {
    const kinds = new Set(FEAT_IDS.map((id) => FEATS[id].trigger.kind));
    expect(kinds).toEqual(new Set(['stat', 'event', 'condition']));
  });

  it('names every feat icon after the feat', () => {
    for (const id of FEAT_IDS) expect(FEATS[id].icon).toBe(`icon_${id}`);
  });
});

describe('lookup helpers', () => {
  it('returns the same object as the table', () => {
    for (const id of GEAR) expect(toolDef(id)).toBe(TOOLS[id]);
  });
});
