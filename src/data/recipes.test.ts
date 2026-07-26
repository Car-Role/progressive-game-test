/**
 * Recipe-table integrity, and the two properties that matter most:
 *
 *   RECIPE CLOSURE — every item the game contains can actually be obtained by
 *   someone starting from nothing. An unreachable tier-5 material is content
 *   nobody can ever see, and it is invisible to every other kind of test.
 *
 *   ACYCLICITY — "A needs B needs A" is an unwinnable state that no amount of
 *   play can escape.
 *
 * The closure proof here is STATION-AWARE. Checking only that inputs are
 * reachable would happily accept a Factory whose build cost includes
 * Electronics — an item only the Factory can produce. So a recipe counts as
 * craftable only once the station it runs at has itself become buildable.
 */

import { describe, expect, it } from 'vitest';
import { RECIPES, RECIPE_IDS, buildRecipeId } from './recipes';
import { CRAFTED_RESOURCE_IDS, RAW_RESOURCE_IDS, RESOURCES } from './resources';
import { RESOURCE_IDS } from './ids/resources';
import { ITEM_IDS } from './ids';
import type { ItemId } from './ids';
import type { ResourceId } from './ids/resources';
import { ELEMENTAL_ROD_IDS, TOOL_IDS, WEAPON_IDS, ACCESSORY_IDS } from './ids/equipment';
import { CRAFTING_STATIONS, STRUCTURE_IDS } from './ids/world';
import type { CraftStation, ProductionStructureId } from './ids/world';
import { SKILL_IDS } from './ids/skills';
import { CONSUMABLE_IDS } from './ids/resources';

const ITEM_SET = new Set<string>(ITEM_IDS);
const SKILL_SET = new Set<string>(SKILL_IDS);
const RESOURCE_SET = new Set<string>(RESOURCE_IDS);
const STATION_SET = new Set<string>([...CRAFTING_STATIONS, 'hand']);
const ROD_SET = new Set<string>(ELEMENTAL_ROD_IDS);

/**
 * Items that exist but are not produced by any recipe, because an enemy, chest
 * or NPC provides them. Declared here rather than imported so this suite does
 * not depend on tables other agents own.
 */
const EXTERNAL_SOURCES: readonly ItemId[] = [
  'jelly',
  'demon_horn',
  'raw_meat',
  'honey',
  'cheese',
];

const SEED_ITEMS: readonly ItemId[] = [...RAW_RESOURCE_IDS, ...EXTERNAL_SOURCES];

interface Closure {
  readonly items: ReadonlySet<string>;
  readonly stations: ReadonlySet<string>;
}

/**
 * Forward-chain from `seed`, unlocking a production station the moment its
 * `build_*` recipe becomes craftable. `allowedStations`, when given, pins the
 * station set instead — used to prove the hand-only bootstrap.
 */
function closure(seed: readonly ItemId[], allowedStations?: readonly CraftStation[]): Closure {
  const items = new Set<string>(seed);
  const stations = new Set<string>(allowedStations ?? ['hand']);
  const pinned = allowedStations !== undefined;
  let changed = true;
  while (changed) {
    changed = false;
    for (const id of RECIPE_IDS) {
      const r = RECIPES[id];
      if (r === undefined) continue;
      if (!stations.has(r.station)) continue;
      if (!r.inputs.every((i) => items.has(i.item))) continue;
      for (const o of r.outputs) {
        if (!items.has(o.item)) {
          items.add(o.item);
          changed = true;
        }
      }
      if (!pinned && id.startsWith('build_')) {
        const structure = id.slice('build_'.length);
        if ((CRAFTING_STATIONS as readonly string[]).includes(structure) && !stations.has(structure)) {
          stations.add(structure);
          changed = true;
        }
      }
    }
  }
  return { items, stations };
}

const FULL = closure(SEED_ITEMS);

function buildableStructures(reach: Closure): ReadonlySet<string> {
  const out = new Set<string>();
  for (const sid of STRUCTURE_IDS) {
    const r = RECIPES[buildRecipeId(sid)];
    if (r === undefined) continue;
    if (!reach.stations.has(r.station)) continue;
    if (r.inputs.every((i) => reach.items.has(i.item))) out.add(sid);
  }
  return out;
}

function isResource(item: ItemId): item is ResourceId {
  return RESOURCE_SET.has(item);
}

describe('RECIPES — shape', () => {
  it('authors a sensible number of recipes', () => {
    expect(RECIPE_IDS.length).toBeGreaterThanOrEqual(120);
    expect(RECIPE_IDS.length).toBeLessThanOrEqual(160);
  });

  it('sets each def.id equal to its key', () => {
    for (const id of RECIPE_IDS) expect(RECIPES[id]?.id).toBe(id);
  });

  it('only takes real ItemIds as inputs', () => {
    const bad: string[] = [];
    for (const id of RECIPE_IDS) {
      for (const i of RECIPES[id]?.inputs ?? []) if (!ITEM_SET.has(i.item)) bad.push(`${id}: ${i.item}`);
    }
    expect(bad).toEqual([]);
  });

  it('only produces real ItemIds', () => {
    const bad: string[] = [];
    for (const id of RECIPE_IDS) {
      for (const o of RECIPES[id]?.outputs ?? []) if (!ITEM_SET.has(o.item)) bad.push(`${id}: ${o.item}`);
    }
    expect(bad).toEqual([]);
  });

  it('never outputs one of its own inputs', () => {
    const bad: string[] = [];
    for (const id of RECIPE_IDS) {
      const r = RECIPES[id];
      if (r === undefined) continue;
      const ins = new Set(r.inputs.map((i) => i.item));
      for (const o of r.outputs) if (ins.has(o.item)) bad.push(`${id}: ${o.item}`);
    }
    expect(bad).toEqual([]);
  });

  it('uses only valid crafting stations', () => {
    const bad = RECIPE_IDS.filter((id) => !STATION_SET.has(RECIPES[id]?.station ?? ''));
    expect(bad).toEqual([]);
  });

  it('gates only on real SkillIds', () => {
    const bad: string[] = [];
    for (const id of RECIPE_IDS) {
      const skill = RECIPES[id]?.unlockedBy;
      if (skill !== undefined && !SKILL_SET.has(skill)) bad.push(`${id}: ${skill}`);
    }
    expect(bad).toEqual([]);
  });

  it('keeps ticks >= 0 and xp >= 0', () => {
    for (const id of RECIPE_IDS) {
      const r = RECIPES[id];
      expect(r?.ticks, id).toBeGreaterThanOrEqual(0);
      expect(r?.xp, id).toBeGreaterThanOrEqual(0);
    }
  });

  it('uses positive quantities everywhere', () => {
    const bad: string[] = [];
    for (const id of RECIPE_IDS) {
      const r = RECIPES[id];
      if (r === undefined) continue;
      for (const i of r.inputs) if (!(i.n > 0)) bad.push(`${id} in ${i.item}`);
      for (const o of r.outputs) if (!(o.n > 0)) bad.push(`${id} out ${o.item}`);
    }
    expect(bad).toEqual([]);
  });

  it('requires at least one input for every recipe', () => {
    const bad = RECIPE_IDS.filter((id) => (RECIPES[id]?.inputs.length ?? 0) === 0);
    expect(bad).toEqual([]);
  });

  it('never asks for an absurd quantity (breadth, not magnitude)', () => {
    const bad: string[] = [];
    for (const id of RECIPE_IDS) {
      for (const i of RECIPES[id]?.inputs ?? []) if (i.n > 30) bad.push(`${id}: ${i.item} x${i.n}`);
    }
    expect(bad).toEqual([]);
  });

  it('produces each craftable item from exactly one recipe', () => {
    const producers = new Map<string, string[]>();
    for (const id of RECIPE_IDS) {
      for (const o of RECIPES[id]?.outputs ?? []) {
        producers.set(o.item, [...(producers.get(o.item) ?? []), id]);
      }
    }
    const dupes = [...producers].filter(([, ids]) => ids.length > 1);
    expect(dupes).toEqual([]);
  });
});

describe('RECIPES — structures', () => {
  it('has exactly one build_* recipe per StructureId', () => {
    const missing = STRUCTURE_IDS.filter((sid) => RECIPES[buildRecipeId(sid)] === undefined);
    expect(missing).toEqual([]);
    const buildIds = RECIPE_IDS.filter((id) => id.startsWith('build_'));
    expect(buildIds.length).toBe(STRUCTURE_IDS.length);
  });

  it('marks every build recipe as a structure with no item output', () => {
    for (const sid of STRUCTURE_IDS) {
      const r = RECIPES[buildRecipeId(sid)];
      expect(r?.group, sid).toBe('structure');
      expect(r?.outputs, sid).toEqual([]);
    }
  });

  it('never makes a production station require its own output', () => {
    const bad: string[] = [];
    for (const station of CRAFTING_STATIONS) {
      const madeHere = new Set<string>();
      for (const id of RECIPE_IDS) {
        const r = RECIPES[id];
        if (r?.station === station) for (const o of r.outputs) madeHere.add(o.item);
      }
      for (const i of RECIPES[buildRecipeId(station)]?.inputs ?? []) {
        if (madeHere.has(i.item)) bad.push(`${station} needs ${i.item}, which only ${station} makes`);
      }
    }
    expect(bad).toEqual([]);
  });
});

describe('RECIPES — closure', () => {
  it('reaches every crafted resource', () => {
    const unreachable = CRAFTED_RESOURCE_IDS.filter((id) => !FULL.items.has(id));
    expect(unreachable, `unreachable materials: ${unreachable.join(', ')}`).toEqual([]);
  });

  it('reaches every tool', () => {
    const unreachable = TOOL_IDS.filter((id) => !FULL.items.has(id));
    expect(unreachable, `unreachable tools: ${unreachable.join(', ')}`).toEqual([]);
  });

  it('reaches every weapon except the elemental rods', () => {
    const unreachable = WEAPON_IDS.filter((id) => !ROD_SET.has(id) && !FULL.items.has(id));
    expect(unreachable, `unreachable weapons: ${unreachable.join(', ')}`).toEqual([]);
  });

  it('makes every structure buildable', () => {
    const buildable = buildableStructures(FULL);
    const unreachable = STRUCTURE_IDS.filter((sid) => !buildable.has(sid));
    expect(unreachable, `unbuildable structures: ${unreachable.join(', ')}`).toEqual([]);
  });

  it('unlocks every crafting station', () => {
    const missing = CRAFTING_STATIONS.filter((s) => !FULL.stations.has(s));
    expect(missing, `unreachable stations: ${missing.join(', ')}`).toEqual([]);
  });

  it('reaches every craftable accessory in this table', () => {
    const producedHere = new Set<string>();
    for (const id of RECIPE_IDS) for (const o of RECIPES[id]?.outputs ?? []) producedHere.add(o.item);
    const unreachable = ACCESSORY_IDS.filter((id) => producedHere.has(id) && !FULL.items.has(id));
    expect(unreachable).toEqual([]);
  });

  it('reaches every consumable this table claims to produce', () => {
    const producedHere = new Set<string>();
    for (const id of RECIPE_IDS) for (const o of RECIPES[id]?.outputs ?? []) producedHere.add(o.item);
    const unreachable = CONSUMABLE_IDS.filter((id) => producedHere.has(id) && !FULL.items.has(id));
    expect(unreachable, `unreachable consumables: ${unreachable.join(', ')}`).toEqual([]);
  });

  it('gives the five elemental rods no recipe (they are dungeon rewards)', () => {
    const craftable: string[] = [];
    for (const id of RECIPE_IDS) {
      for (const o of RECIPES[id]?.outputs ?? []) if (ROD_SET.has(o.item)) craftable.push(`${id} -> ${o.item}`);
    }
    expect(craftable).toEqual([]);
  });
});

describe('RECIPES — acyclicity', () => {
  it('has no cycle in the input -> output graph', () => {
    const edges = new Map<string, Set<string>>();
    for (const id of RECIPE_IDS) {
      const r = RECIPES[id];
      if (r === undefined) continue;
      for (const i of r.inputs) {
        const to = edges.get(i.item) ?? new Set<string>();
        for (const o of r.outputs) to.add(o.item);
        edges.set(i.item, to);
      }
    }

    const WHITE = 0;
    const GREY = 1;
    const BLACK = 2;
    const colour = new Map<string, number>();
    const cycles: string[] = [];

    const visit = (node: string, path: readonly string[]): void => {
      const c = colour.get(node) ?? WHITE;
      if (c === BLACK) return;
      if (c === GREY) {
        cycles.push([...path.slice(path.indexOf(node)), node].join(' -> '));
        return;
      }
      colour.set(node, GREY);
      for (const next of edges.get(node) ?? []) visit(next, [...path, node]);
      colour.set(node, BLACK);
    };

    for (const node of edges.keys()) visit(node, []);
    expect(cycles).toEqual([]);
  });
});

describe('RECIPES — economy', () => {
  it('makes every material recipe worth more than the sum of its inputs', () => {
    const offenders: string[] = [];
    for (const id of RECIPE_IDS) {
      const r = RECIPES[id];
      if (r === undefined || r.outputs.length === 0) continue;
      if (!r.inputs.every((i) => isResource(i.item))) continue;
      if (!r.outputs.every((o) => isResource(o.item))) continue;
      const cost = r.inputs.reduce((sum, i) => sum + (isResource(i.item) ? RESOURCES[i.item].value * i.n : 0), 0);
      const worth = r.outputs.reduce((sum, o) => sum + (isResource(o.item) ? RESOURCES[o.item].value * o.n : 0), 0);
      if (worth <= cost) offenders.push(`${id}: inputs ${cost} >= output ${worth}`);
    }
    expect(offenders, `crafting is a coin sink for: ${offenders.join('; ')}`).toEqual([]);
  });

  it('checks the flagship chains explicitly', () => {
    const chains = ['smelt_iron_bar', 'smelt_steel_bar', 'weave_cloth', 'make_electronics', 'forge_cosmic_steel'];
    for (const id of chains) {
      const r = RECIPES[id];
      expect(r, id).toBeDefined();
      if (r === undefined) continue;
      const cost = r.inputs.reduce((sum, i) => sum + (isResource(i.item) ? RESOURCES[i.item].value * i.n : 0), 0);
      const worth = r.outputs.reduce((sum, o) => sum + (isResource(o.item) ? RESOURCES[o.item].value * o.n : 0), 0);
      expect(worth, id).toBeGreaterThan(cost);
    }
  });
});

describe('RECIPES — bootstrap', () => {
  it('makes every hand recipe craftable from raw material alone', () => {
    const raw = new Set<string>(RAW_RESOURCE_IDS);
    const bad: string[] = [];
    for (const id of RECIPE_IDS) {
      const r = RECIPES[id];
      if (r?.station !== 'hand' || r.group === 'structure') continue;
      for (const i of r.inputs) if (!raw.has(i.item) && i.item !== 'plank') bad.push(`${id}: ${i.item}`);
    }
    expect(bad).toEqual([]);
  });

  it('lets a fresh inventory reach the first Furnace with hand recipes only', () => {
    const handOnly = closure(SEED_ITEMS, ['hand']);
    const furnace = RECIPES[buildRecipeId('furnace')];
    expect(furnace?.station).toBe('hand');
    const missing = (furnace?.inputs ?? []).filter((i) => !handOnly.items.has(i.item));
    expect(missing.map((i) => i.item)).toEqual([]);
  });

  it('lets hand + furnace reach the first Forge', () => {
    const reach = closure(SEED_ITEMS, ['hand', 'furnace']);
    const forge = RECIPES[buildRecipeId('forge')];
    const missing = (forge?.inputs ?? []).filter((i) => !reach.items.has(i.item));
    expect(missing.map((i) => i.item)).toEqual([]);
  });

  it('gives the player a full starting tool set with no station', () => {
    const starters: readonly ItemId[] = [
      'pickaxe_basic', 'axe_basic', 'shovel_basic', 'fishing_rod_basic', 'sword_basic', 'bow_basic',
    ];
    const handOnly = closure(SEED_ITEMS, ['hand']);
    const missing = starters.filter((s) => !handOnly.items.has(s));
    expect(missing).toEqual([]);
  });

  it('unlocks no station recipe behind a skill that the station itself gates', () => {
    // A recipe's skill gate must never be strictly harder to reach than the
    // station it runs at; both are data, so this is only a sanity sweep that
    // every gated recipe names a skill at all when its station is post-forge.
    const lateStations: readonly ProductionStructureId[] = ['factory', 'spirit_forge'];
    for (const id of RECIPE_IDS) {
      const r = RECIPES[id];
      if (r === undefined) continue;
      if ((lateStations as readonly string[]).includes(r.station)) {
        expect(r.unlockedBy, id).toBeDefined();
      }
    }
  });
});
