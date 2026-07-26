/**
 * The 64-skill tree.
 *
 * Sixteen nodes per category laid out on a 4x4 grid, unlocked by 4-way
 * orthogonal adjacency from the category root at (0,0). A 4x4 grid is fully
 * reachable from its corner, so all 64 nodes are reachable in exactly 64
 * unlocks — which is exactly the number of points a level-65 player has. The
 * tree is therefore a ROUTE choice, never a budget choice, and no node can ever
 * be permanently dead. `skills.test.ts` asserts that reachability by BFS rather
 * than trusting the layout, because the property is the whole design.
 *
 * `col`/`row` are computed from the id's index inside `SKILLS_BY_CATEGORY`, not
 * hand-written: a hand-written grid is the one place a duplicate coordinate (and
 * with it an unreachable node) could slip in.
 *
 * What is NOT here: unlocked recipes. A recipe declares its own `unlockedBy`,
 * so the relationship lives in one place; the skill tooltip derives its "unlocks"
 * list by filtering recipes.
 */

import type { SpriteName } from '../generated/assets.gen';
import type { SkillCategory, SkillId } from './ids';
import { SKILLS_BY_CATEGORY, skillGridPos } from './ids';
import type { Modifier } from './schema/effects';
import type { SkillDef } from './schema/progression';
import { t } from '../core/types';

// ---------------------------------------------------------------------------
// Construction helpers
// ---------------------------------------------------------------------------

/**
 * Sprite frames are derived mechanically from the id vocabulary, so the icon of
 * every skill is `icon_<id>`. Spelling it as a template literal makes a missing
 * frame a compile error instead of a pink square.
 */
function iconOf(id: SkillId): SpriteName {
  return `icon_${id}`;
}

function indexOf(category: SkillCategory, id: SkillId): number {
  const list: readonly SkillId[] = SKILLS_BY_CATEGORY[category];
  const i = list.indexOf(id);
  if (i < 0) throw new Error(`Skill ${id} is not in category ${category}`);
  return i;
}

/** A non-root node. Its prerequisite is grid adjacency, computed, never listed. */
function node(category: SkillCategory, id: SkillId, mods: readonly Modifier[]): SkillDef {
  const { col, row } = skillGridPos(indexOf(category, id));
  return {
    id,
    category,
    icon: iconOf(id),
    col,
    row,
    mods,
    name: t(`skill.${id}.name`),
    desc: t(`skill.${id}.desc`),
  };
}

/** One of the four roots: no prerequisite, the only entry points into the tree. */
function root(category: SkillCategory, id: SkillId, mods: readonly Modifier[]): SkillDef {
  return { ...node(category, id, mods), isRoot: true };
}

const add = (stat: Modifier['stat'], value: number): Modifier => ({ stat, op: 'add', value });

// ---------------------------------------------------------------------------
// Industry — making things faster, cheaper, and without you standing there
// ---------------------------------------------------------------------------

const INDUSTRY: readonly SkillDef[] = [
  root('industry', 'industry', [add('craftSpeed', 0.1), add('structureSpeed', 0.05)]),
  node('industry', 'sewing', [
    { stat: 'craftSpeed', op: 'add', value: 0.2, scope: { structure: ['sewing_station'] } },
  ]),
  node('industry', 'textiles', [add('craftCostReduction', 0.05)]),
  /** Jewelry is Industry rather than Economy because the value is added by the
   *  crafting, not by the haggling. */
  node('industry', 'jewelry', [
    { stat: 'sellValue', op: 'add', value: 0.25, scope: { item: ['ruby', 'emerald', 'topaz', 'amethyst'] } },
  ]),
  node('industry', 'carpentry', [add('structureCostReduction', 0.08)]),
  node('industry', 'smelting', [add('smeltSpeed', 0.25)]),
  node('industry', 'craftsmanship', [add('craftSpeed', 0.15)]),
  node('industry', 'physics', [add('structureRange', 1), add('droidSpeed', 0.1)]),
  node('industry', 'masonry', [add('structureSpeed', 0.15), add('structureCostReduction', 0.05)]),
  node('industry', 'machinery', [add('automationYield', 0.15)]),
  node('industry', 'automation', [add('droidSpeed', 0.25), add('automationYield', 0.1)]),
  node('industry', 'engineering', [add('structureSpeed', 0.2), add('structureRange', 1)]),
  /** Ballistics reads as combat but is bought with Industry, because what it
   *  actually upgrades is the Ballista structure. */
  node('industry', 'ballistics', [add('projectileSpeed', 0.2), add('attackRange', 8)]),
  node('industry', 'drilling', [
    add('oreYield', 0.2),
    { stat: 'automationYield', op: 'add', value: 0.25, scope: { structure: ['quarry', 'mining_rod'] } },
  ]),
  node('industry', 'manufacturing', [add('craftSpeed', 0.25), add('craftCostReduction', 0.1)]),
  node('industry', 'lasers', [add('automationYield', 0.3), add('droidSpeed', 0.3)]),
];

// ---------------------------------------------------------------------------
// Economy — coins in, coins out, and the land they buy
// ---------------------------------------------------------------------------

const ECONOMY: readonly SkillDef[] = [
  root('economy', 'economy', [add('sellValue', 0.1)]),
  node('economy', 'coinage', [add('enemyCoinDrop', 0.3)]),
  /** Buy cost is a `scale` stat with neutral 1, so -0.08 reads "8% cheaper". */
  node('economy', 'trade', [add('buyCost', -0.08)]),
  node('economy', 'commerce', [add('sellValue', 0.15)]),
  node('economy', 'storage', [add('inventorySlots', 4)]),
  node('economy', 'banking', [add('bankInterest', 0.01)]),
  node('economy', 'artistry', [
    { stat: 'sellValue', op: 'add', value: 0.2, scope: { item: ['gold_bar', 'silver_bar', 'royal_cloth', 'royal_steel'] } },
  ]),
  node('economy', 'supply', [add('marketRestockSpeed', 0.3)]),
  node('economy', 'optics', [
    { stat: 'structureRange', op: 'add', value: 2, scope: { structure: ['market', 'lighthouse'] } },
  ]),
  node('economy', 'treasury', [add('bankInterest', 0.015)]),
  node('economy', 'bargain', [add('buyCost', -0.12), add('landCost', -0.05)]),
  node('economy', 'gambling', [add('gamblingLuck', 0.1)]),
  node('economy', 'architecture', [add('landCost', -0.1), add('structureCostReduction', 0.05)]),
  node('economy', 'logistics', [add('inventorySlots', 6), add('marketRestockSpeed', 0.2)]),
  /** Colonisation is the answer to the late-game land wall: the curve is already
   *  soft-capped in BALANCE, and this bends it again. */
  node('economy', 'colonization', [add('landCost', -0.2)]),
  node('economy', 'capitalism', [add('sellValue', 0.25), add('coinCapacity', 100_000)]),
];

// ---------------------------------------------------------------------------
// Foraging — every way the world gives you something
// ---------------------------------------------------------------------------

const FORAGING: readonly SkillDef[] = [
  root('foraging', 'foraging', [add('gatherYield', 0.1)]),
  node('foraging', 'gathering', [add('gatherSpeed', 0.15)]),
  node('foraging', 'farming', [add('cropYield', 0.2)]),
  node('foraging', 'agriculture', [add('cropYield', 0.3)]),
  node('foraging', 'woodcutting', [add('woodYield', 0.3)]),
  node('foraging', 'fishing', [add('fishYield', 0.25), add('fishSpeed', 0.2)]),
  node('foraging', 'cooking', [add('maxEnergy', 25), add('healthRegen', 0.5)]),
  node('foraging', 'voracity', [add('maxEnergy', 40), add('energyRegen', 1.5)]),
  node('foraging', 'mining', [add('stoneYield', 0.3)]),
  node('foraging', 'hunting', [add('enemyDropRate', 0.25)]),
  node('foraging', 'looting', [add('enemyDropRate', 0.2), add('enemyCoinDrop', 0.2)]),
  node('foraging', 'gluttony', [add('maxHealth', 20), add('healthRegen', 1)]),
  node('foraging', 'prospecting', [add('gemChance', 0.05)]),
  node('foraging', 'geology', [add('coalChance', 0.08)]),
  node('foraging', 'deposit', [add('digYield', 0.35), add('archaeologyChance', 0.02)]),
  /** Energy cost is a `scale` stat: -0.1 is a 10% discount on every swing. */
  node('foraging', 'calciverous', [add('oreYield', 0.3), add('gatherEnergyCost', -0.1)]),
];

// ---------------------------------------------------------------------------
// Magic — potions, scrolls, and the combat branch that hangs off them
// ---------------------------------------------------------------------------

const MAGIC: readonly SkillDef[] = [
  root('magic', 'magic', [add('potionPotency', 0.1)]),
  node('magic', 'alchemy', [add('potionPotency', 0.2)]),
  node('magic', 'inscription', [add('scrollPotency', 0.2)]),
  node('magic', 'novice_potions', [add('potionPotency', 0.15), add('buffDuration', 0.1)]),
  node('magic', 'expert_potions', [add('potionPotency', 0.3)]),
  node('magic', 'novice_scrolls', [add('scrollPotency', 0.15)]),
  node('magic', 'expert_scrolls', [add('scrollPotency', 0.3)]),
  node('magic', 'thaumaturgy', [add('buffDuration', 0.3), add('shrineCooldown', -0.2)]),
  node('magic', 'summoning', [add('projectileCount', 1)]),
  /** Reagency discounts the two magic stations specifically, so it is worth
   *  taking even for a player who never fights. */
  node('magic', 'reagency', [
    { stat: 'craftCostReduction', op: 'add', value: 0.12, scope: { structure: ['cauldron', 'inscription_table'] } },
  ]),
  node('magic', 'faith', [add('shrineCooldown', -0.25), add('maxHealth', 15)]),
  node('magic', 'pet', [add('moveSpeed', 0.1), add('gatherYield', 0.05)]),
  node('magic', 'combat', [add('attackDamage', 3), add('attackSpeed', 0.1)]),
  node('magic', 'evasion', [add('evasion', 0.1), add('moveSpeed', 0.08)]),
  node('magic', 'prowess', [add('critChance', 0.08), add('critDamage', 0.25)]),
  node('magic', 'nuclear', [add('attackDamage', 8), add('damageReduction', 0.1)]),
];

// ---------------------------------------------------------------------------
// The table
// ---------------------------------------------------------------------------

function index(defs: readonly (readonly SkillDef[])[]): Record<SkillId, SkillDef> {
  const out = {} as Record<SkillId, SkillDef>;
  for (const group of defs) for (const d of group) out[d.id] = d;
  return out;
}

/**
 * Total over `SkillId`. `Record` rather than `Partial<Record>` is what makes a
 * missing skill a compile error instead of an `undefined` at runtime.
 */
export const SKILLS: Record<SkillId, SkillDef> = index([INDUSTRY, ECONOMY, FORAGING, MAGIC]);

export function skillDef(id: SkillId): SkillDef {
  return SKILLS[id];
}

/**
 * 4-way orthogonal neighbours within the same category.
 *
 * Semantics are OR: a non-root node unlocks once ANY neighbour is unlocked. That
 * is deliberately different from `SkillDef.prereq`, which is AND — a hard gate
 * for the rare deliberate exception. Keeping the two relations separate here is
 * what lets the unlock rule and the reachability test read the same edges
 * without either having to re-derive the other's meaning.
 */
export function skillNeighbors(id: SkillId): readonly SkillId[] {
  const def = SKILLS[id];
  const out: SkillId[] = [];
  for (const other of SKILLS_BY_CATEGORY[def.category] as readonly SkillId[]) {
    if (other === id) continue;
    const o = SKILLS[other];
    if (Math.abs(o.col - def.col) + Math.abs(o.row - def.row) === 1) out.push(other);
  }
  return out;
}
