/**
 * Data-integrity tests for the 35 structures.
 *
 * These assert the *invariants* the rest of the codebase is allowed to rely on
 * (every structure is demolishable, every sprite resolves, every automated
 * structure declares its behaviour), not the specific numbers — so a balance
 * pass can retune the table without rewriting this file.
 */

import { describe, expect, it } from 'vitest';
import { SPRITE_FRAMES } from '../generated/assets.gen';
import { CRAFTING_STATIONS, STRUCTURE_IDS } from './ids/world';
import type { AutomationStructureId, StructureId } from './ids/world';
import type { StatKey } from './schema/effects';
import { STRUCTURES, buildRecipeId } from './structures';

const IDS = STRUCTURE_IDS as readonly StructureId[];

const AUTOMATION_IDS: readonly AutomationStructureId[] = [
  'mining_rod', 'fish_trap', 'offshore_drill', 'quarry', 'droid', 'ballista',
];

/**
 * Hand-copied from the `StatKey` union. Typed as `StatKey[]`, so `tsc` rejects
 * a stale entry here the moment the union changes — the list cannot silently
 * drift out of date the way a bare string array would.
 */
const KNOWN_STAT_KEYS: readonly StatKey[] = [
  'maxHealth', 'maxEnergy', 'healthRegen', 'energyRegen', 'moveSpeed', 'evasion',
  'lifesteal', 'damageReduction', 'gatherYield', 'gatherSpeed', 'gatherEnergyCost',
  'toolPower', 'woodYield', 'stoneYield', 'oreYield', 'gemChance', 'coalChance',
  'cropYield', 'fishYield', 'fishSpeed', 'digYield', 'archaeologyChance',
  'attackDamage', 'attackSpeed', 'attackRange', 'critChance', 'critDamage',
  'knockback', 'projectileSpeed', 'projectileCount', 'enemyDropRate', 'enemyCoinDrop',
  'craftSpeed', 'craftCostReduction', 'smeltSpeed', 'structureSpeed', 'structureRange',
  'structureCostReduction', 'automationYield', 'droidSpeed', 'sellValue', 'buyCost',
  'bankInterest', 'marketRestockSpeed', 'gamblingLuck', 'landCost', 'coinCapacity',
  'xpGain', 'inventorySlots', 'buffDuration', 'potionPotency', 'scrollPotency',
  'shrineCooldown',
];

const isSprite = (name: string): boolean => Object.hasOwn(SPRITE_FRAMES, name);

describe('structures: completeness', () => {
  it('defines all 35 structures', () => {
    expect(Object.keys(STRUCTURES).sort()).toEqual([...IDS].sort());
  });

  it('has exactly 35 entries', () => {
    expect(IDS).toHaveLength(35);
    expect(Object.keys(STRUCTURES)).toHaveLength(35);
  });

  it('keys its entries by their own id', () => {
    for (const id of IDS) expect(STRUCTURES[id].id).toBe(id);
  });

  it('gives every structure a name and a description key', () => {
    for (const id of IDS) {
      expect(String(STRUCTURES[id].name).length).toBeGreaterThan(0);
      expect(String(STRUCTURES[id].desc).length).toBeGreaterThan(0);
    }
  });
});

describe('structures: sprites', () => {
  it('points every structure at a real sprite frame', () => {
    for (const id of IDS) {
      expect(isSprite(STRUCTURES[id].sprite), `${id} -> ${STRUCTURES[id].sprite}`).toBe(true);
    }
  });
});

describe('structures: demolition', () => {
  // The single loudest complaint about the game this succeeds was structures
  // that could not be removed. There is no opt-out here, and this proves it.
  it('defines a refund for every structure', () => {
    for (const id of IDS) expect(typeof STRUCTURES[id].refund).toBe('number');
  });

  it('keeps every refund inside 0..1', () => {
    for (const id of IDS) {
      const r = STRUCTURES[id].refund;
      expect(r, id).toBeGreaterThanOrEqual(0);
      expect(r, id).toBeLessThanOrEqual(1);
    }
  });

  it('never sets a refund to zero — demolishing is never pure loss', () => {
    for (const id of IDS) expect(STRUCTURES[id].refund, id).toBeGreaterThan(0);
  });
});

describe('structures: crafting stations', () => {
  it('flags all 9 crafting stations', () => {
    for (const id of CRAFTING_STATIONS) expect(STRUCTURES[id].station, id).toBe(true);
    expect(CRAFTING_STATIONS).toHaveLength(9);
  });

  it('flags nothing else as a station', () => {
    const stations = IDS.filter((id) => STRUCTURES[id].station === true);
    expect(stations.sort()).toEqual([...CRAFTING_STATIONS].sort());
  });

  it('categorises every station as production', () => {
    for (const id of CRAFTING_STATIONS) expect(STRUCTURES[id].category).toBe('production');
  });
});

describe('structures: automation', () => {
  it('gives all 6 automation structures an automation behaviour', () => {
    for (const id of AUTOMATION_IDS) expect(STRUCTURES[id].automation, id).toBeDefined();
  });

  it('uses the designed behaviour kind for each', () => {
    expect(STRUCTURES.mining_rod.automation?.kind).toBe('harvestNodes');
    expect(STRUCTURES.fish_trap.automation?.kind).toBe('generate');
    expect(STRUCTURES.offshore_drill.automation?.kind).toBe('generate');
    expect(STRUCTURES.quarry.automation?.kind).toBe('spawnNodes');
    expect(STRUCTURES.droid.automation?.kind).toBe('collect');
    expect(STRUCTURES.ballista.automation?.kind).toBe('attack');
  });

  it('accrues coins at the bank and water at the sprinkler', () => {
    expect(STRUCTURES.bank.automation?.kind).toBe('coins');
    expect(STRUCTURES.sprinkler.automation?.kind).toBe('water');
  });

  it('gives every automation behaviour a positive period', () => {
    for (const id of IDS) {
      const a = STRUCTURES[id].automation;
      if (a === undefined) continue;
      expect(a.periodTicks, id).toBeGreaterThan(0);
    }
  });

  it('gives every radius-bearing behaviour a positive radius', () => {
    for (const id of IDS) {
      const a = STRUCTURES[id].automation;
      if (a === undefined || !('radius' in a)) continue;
      expect(a.radius, id).toBeGreaterThan(0);
    }
  });
});

describe('structures: auras', () => {
  const withAura = IDS.filter((id) => STRUCTURES[id].aura !== undefined);

  it('is limited to the lighthouse and the power plant', () => {
    expect(withAura.sort()).toEqual(['lighthouse', 'power_plant']);
  });

  it('gives every aura a positive radius', () => {
    for (const id of withAura) expect(STRUCTURES[id].aura?.radius ?? 0, id).toBeGreaterThan(0);
  });

  it('uses only real StatKeys in aura modifiers', () => {
    for (const id of withAura) {
      for (const mod of STRUCTURES[id].aura?.mods ?? []) {
        expect(KNOWN_STAT_KEYS, `${id}: ${mod.stat}`).toContain(mod.stat);
      }
    }
  });

  it('scopes each aura to real structure ids', () => {
    for (const id of withAura) {
      for (const target of STRUCTURES[id].aura?.affects ?? []) {
        expect(IDS, `${id} affects ${target}`).toContain(target);
      }
    }
  });

  it('has the power plant boost structureSpeed and the lighthouse boost yields', () => {
    expect(STRUCTURES.power_plant.aura?.mods.map((m) => m.stat)).toContain('structureSpeed');
    expect(STRUCTURES.lighthouse.aura?.mods.map((m) => m.stat)).toContain('automationYield');
  });
});

describe('structures: placement', () => {
  it('gives every footprint positive integer dimensions', () => {
    for (const id of IDS) {
      const [w, h] = STRUCTURES[id].placement.footprint;
      expect(Number.isInteger(w) && w > 0, `${id} width`).toBe(true);
      expect(Number.isInteger(h) && h > 0, `${id} height`).toBe(true);
    }
  });

  it('keeps maxCount a positive integer wherever it is set', () => {
    for (const id of IDS) {
      const max = STRUCTURES[id].placement.maxCount;
      if (max === undefined) continue;
      expect(Number.isInteger(max) && max >= 1, id).toBe(true);
    }
  });

  it('allows exactly one museum', () => {
    expect(STRUCTURES.museum.placement.maxCount).toBe(1);
  });

  it('requires the offshore drill to sit next to water', () => {
    expect(STRUCTURES.offshore_drill.placement.adjacentTo).toContain('water');
  });

  it('places bridges and landfill on water', () => {
    expect(STRUCTURES.bridge.placement.on).toBe('water');
    expect(STRUCTURES.landfill.placement.on).toBe('water');
  });

  it('does not require ownership for worldgen structures', () => {
    expect(STRUCTURES.shrine.placement.requiresOwned).toBe(false);
    expect(STRUCTURES.portal.placement.requiresOwned).toBe(false);
  });
});

describe('structures: upgrades and recipes', () => {
  it('restricts nuclear upgrades to production and automation', () => {
    for (const id of IDS) {
      const def = STRUCTURES[id];
      if (def.nuclearUpgradeable) {
        expect(['production', 'automation'], id).toContain(def.category);
      }
    }
  });

  it('marks all 15 production and automation structures nuclear-upgradeable', () => {
    const upgradeable = IDS.filter((id) => STRUCTURES[id].nuclearUpgradeable);
    expect(upgradeable).toHaveLength(15);
  });

  it('names every recipe with the build_<id> convention', () => {
    // recipes.ts is owned by another agent and may not have landed; only the
    // id string is asserted, which is the contract between the two files.
    for (const id of IDS) {
      const recipe = STRUCTURES[id].recipe;
      if (recipe === undefined) continue;
      expect(recipe, id).toBe(`build_${id}`);
    }
  });

  it('makes every structure craftable', () => {
    // recipes.ts generates a `build_<id>` for every StructureId, so nothing here
    // may be unbuildable — a structure the player can only find is a structure
    // they can lose permanently.
    const uncraftable = IDS.filter((id) => STRUCTURES[id].recipe === undefined);
    expect(uncraftable).toEqual([]);
  });

  it('reports the recipe id through buildRecipeId', () => {
    expect(buildRecipeId('furnace')).toBe('build_furnace');
    expect(buildRecipeId('shrine')).toBe('build_shrine');
  });
});

describe('structures: optional numeric fields', () => {
  it('keeps every declared light radius positive', () => {
    for (const id of IDS) {
      const light = STRUCTURES[id].light;
      if (light === undefined) continue;
      expect(light, id).toBeGreaterThan(0);
    }
  });

  it('keeps every declared buffer cap positive', () => {
    for (const id of IDS) {
      const cap = STRUCTURES[id].bufferCap;
      if (cap === undefined) continue;
      expect(cap, id).toBeGreaterThan(0);
    }
  });
});
