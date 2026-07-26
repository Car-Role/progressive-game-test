/**
 * Consumables: 10 foods, 9 potions, 7 scrolls.
 *
 * `use` is an ordered `EffectSpec[]`, which is the imperative half of the effect
 * vocabulary — the declarative half (`Modifier`) is reached through the `buff`
 * effect, so a potion's bonuses are the same objects a skill or a ring produces
 * and get the same tooltip for free.
 *
 * Scrolls are deliberately NOT more buffs. A scroll changes the world — it grows
 * the field, seeds a vein, reveals the map, or drops a boss on your head — which
 * is the only way a single-use item is worth carrying past the early game.
 *
 * Cooldowns are keyed by `kind` on the consuming side, so a potion cooldown
 * never blocks eating.
 */

import type { ConsumableId, FoodId, PotionId, ScrollId } from './ids';
import { CONSUMABLE_IDS } from './ids';
import type { EffectSpec, Modifier } from './schema/effects';
import type { ConsumableDef } from './schema/items';
import { secondsToTicks } from '../core/System';
import { t } from '../core/types';

const add = (stat: Modifier['stat'], value: number): Modifier => ({ stat, op: 'add', value });

const SHORT = secondsToTicks(60);
const MEDIUM = secondsToTicks(180);
const LONG = secondsToTicks(420);

const buff = (mods: readonly Modifier[], ticks: number, tag: 'food' | 'potion' | 'scroll'): EffectSpec => ({
  e: 'buff',
  mods,
  ticks,
  tag,
});

interface Spec {
  readonly kind: ConsumableDef['kind'];
  readonly value: number;
  readonly stack: number;
  readonly use: readonly EffectSpec[];
  readonly cooldownTicks: number;
  readonly unlockedBy?: ConsumableDef['unlockedBy'];
}

// ---------------------------------------------------------------------------
// Food — cheap, stacks high, and the buffs are small enough to be ambient
// ---------------------------------------------------------------------------

const FOOD_COOLDOWN = secondsToTicks(4);

const FOODS: Record<FoodId, Spec> = {
  /** Edible, barely. The point of raw meat is that cooking it is worth doing. */
  raw_meat: { kind: 'food', value: 6, stack: 99, use: [{ e: 'heal', n: 4 }], cooldownTicks: FOOD_COOLDOWN },
  cooked_meat: {
    kind: 'food',
    value: 24,
    stack: 99,
    use: [{ e: 'heal', n: 25 }, buff([add('attackDamage', 2)], SHORT, 'food')],
    cooldownTicks: FOOD_COOLDOWN,
    unlockedBy: 'cooking',
  },
  bread: {
    kind: 'food',
    value: 18,
    stack: 99,
    use: [{ e: 'energy', n: 35 }],
    cooldownTicks: FOOD_COOLDOWN,
    unlockedBy: 'cooking',
  },
  cooked_fish: {
    kind: 'food',
    value: 26,
    stack: 99,
    use: [{ e: 'heal', n: 18 }, { e: 'energy', n: 15 }, buff([add('fishYield', 0.15)], MEDIUM, 'food')],
    cooldownTicks: FOOD_COOLDOWN,
    unlockedBy: 'cooking',
  },
  berry_pie: {
    kind: 'food',
    value: 45,
    stack: 50,
    use: [{ e: 'heal', n: 30 }, buff([add('gatherYield', 0.15)], MEDIUM, 'food')],
    cooldownTicks: FOOD_COOLDOWN,
    unlockedBy: 'cooking',
  },
  pumpkin_soup: {
    kind: 'food',
    value: 55,
    stack: 50,
    use: [{ e: 'energy', n: 60 }, buff([add('maxHealth', 20), add('healthRegen', 1)], MEDIUM, 'food')],
    cooldownTicks: FOOD_COOLDOWN,
    unlockedBy: 'voracity',
  },
  sugar: {
    kind: 'food',
    value: 20,
    stack: 99,
    use: [{ e: 'energy', n: 40 }, buff([add('moveSpeed', 0.2)], SHORT, 'food')],
    cooldownTicks: FOOD_COOLDOWN,
    unlockedBy: 'cooking',
  },
  cheese: {
    kind: 'food',
    value: 40,
    stack: 50,
    use: [{ e: 'heal', n: 20 }, buff([add('damageReduction', 0.08)], MEDIUM, 'food')],
    cooldownTicks: FOOD_COOLDOWN,
    unlockedBy: 'cooking',
  },
  honey: {
    kind: 'food',
    value: 35,
    stack: 50,
    use: [{ e: 'heal', n: 15 }, { e: 'energy', n: 25 }, buff([add('energyRegen', 2)], MEDIUM, 'food')],
    cooldownTicks: FOOD_COOLDOWN,
    unlockedBy: 'cooking',
  },
  /** The only food that pays into progression rather than into a fight. */
  fortune_cookie: {
    kind: 'food',
    value: 90,
    stack: 50,
    use: [buff([add('xpGain', 0.25), add('gamblingLuck', 0.1)], LONG, 'food')],
    cooldownTicks: FOOD_COOLDOWN,
    unlockedBy: 'gluttony',
  },
};

// ---------------------------------------------------------------------------
// Potions — brewed at the Cauldron. Scaled by `potionPotency`.
// ---------------------------------------------------------------------------

const POTION_COOLDOWN = secondsToTicks(10);

const POTIONS: Record<PotionId, Spec> = {
  healing_potion: {
    kind: 'potion',
    value: 60,
    stack: 30,
    use: [{ e: 'heal', n: 60 }],
    cooldownTicks: POTION_COOLDOWN,
    unlockedBy: 'novice_potions',
  },
  energy_potion: {
    kind: 'potion',
    value: 60,
    stack: 30,
    use: [{ e: 'energy', n: 100 }],
    cooldownTicks: POTION_COOLDOWN,
    unlockedBy: 'novice_potions',
  },
  wisdom_draught: {
    kind: 'potion',
    value: 180,
    stack: 20,
    use: [buff([add('xpGain', 0.5)], LONG, 'potion')],
    cooldownTicks: POTION_COOLDOWN,
    unlockedBy: 'alchemy',
  },
  liquid_luck: {
    kind: 'potion',
    value: 240,
    stack: 20,
    use: [
      buff([add('gemChance', 0.15), add('archaeologyChance', 0.05), add('gamblingLuck', 0.15)], MEDIUM, 'potion'),
    ],
    cooldownTicks: POTION_COOLDOWN,
    unlockedBy: 'expert_potions',
  },
  /** Offensive potions exist so Alchemy is a viable combat route on its own. */
  mandragora: {
    kind: 'potion',
    value: 160,
    stack: 20,
    use: [{ e: 'damageArea', radius: 96, dmg: 45, element: 'necro' }],
    cooldownTicks: POTION_COOLDOWN,
    unlockedBy: 'alchemy',
  },
  thunderstrike: {
    kind: 'potion',
    value: 220,
    stack: 20,
    use: [{ e: 'damageArea', radius: 128, dmg: 70, element: 'thunder' }],
    cooldownTicks: POTION_COOLDOWN,
    unlockedBy: 'expert_potions',
  },
  greedy_mixture: {
    kind: 'potion',
    value: 260,
    stack: 20,
    use: [buff([add('sellValue', 0.5), add('enemyCoinDrop', 1)], MEDIUM, 'potion')],
    cooldownTicks: POTION_COOLDOWN,
    unlockedBy: 'expert_potions',
  },
  dragon_philtre: {
    kind: 'potion',
    value: 320,
    stack: 20,
    use: [buff([add('attackDamage', 15), add('critDamage', 0.5)], MEDIUM, 'potion')],
    cooldownTicks: POTION_COOLDOWN,
    unlockedBy: 'expert_potions',
  },
  /**
   * A trade, not an upgrade: the damage reduction goes DOWN. A consumable with
   * a real cost is the only kind worth thinking about before drinking.
   */
  bloodfury_cocktail: {
    kind: 'potion',
    value: 340,
    stack: 20,
    use: [
      buff([add('lifesteal', 0.15), add('attackSpeed', 0.3), add('damageReduction', -0.1)], MEDIUM, 'potion'),
    ],
    cooldownTicks: POTION_COOLDOWN,
    unlockedBy: 'thaumaturgy',
  },
};

// ---------------------------------------------------------------------------
// Scrolls — written at the Inscription Table. World effects, one use each.
// ---------------------------------------------------------------------------

const SCROLL_COOLDOWN = secondsToTicks(20);

const SCROLLS: Record<ScrollId, Spec> = {
  sage_scroll: {
    kind: 'scroll',
    value: 150,
    stack: 20,
    use: [{ e: 'reveal', radius: 512 }],
    cooldownTicks: SCROLL_COOLDOWN,
    unlockedBy: 'novice_scrolls',
  },
  /** Building materials on demand — the answer to "I am four planks short". */
  builder_scroll: {
    kind: 'scroll',
    value: 200,
    stack: 20,
    use: [
      { e: 'spawnNodes', node: 'tree', n: 6, radius: 128 },
      { e: 'spawnNodes', node: 'rock', n: 6, radius: 128 },
    ],
    cooldownTicks: SCROLL_COOLDOWN,
    unlockedBy: 'inscription',
  },
  druid_scroll: {
    kind: 'scroll',
    value: 220,
    stack: 20,
    use: [{ e: 'growCrops', radius: 192 }],
    cooldownTicks: SCROLL_COOLDOWN,
    unlockedBy: 'inscription',
  },
  wizard_scroll: {
    kind: 'scroll',
    value: 300,
    stack: 20,
    use: [{ e: 'transformEnemies', radius: 224 }],
    cooldownTicks: SCROLL_COOLDOWN,
    unlockedBy: 'expert_scrolls',
  },
  miner_scroll: {
    kind: 'scroll',
    value: 280,
    stack: 20,
    use: [
      { e: 'spawnNodes', node: 'iron_rock', n: 5, radius: 112 },
      { e: 'spawnNodes', node: 'coal_rock', n: 3, radius: 112 },
    ],
    cooldownTicks: SCROLL_COOLDOWN,
    unlockedBy: 'novice_scrolls',
  },
  /** A scroll that can kill you is a scroll players remember. */
  demon_scroll: {
    kind: 'scroll',
    value: 500,
    stack: 10,
    use: [{ e: 'summonBoss', boss: 'great_demon' }],
    cooldownTicks: SCROLL_COOLDOWN,
    unlockedBy: 'expert_scrolls',
  },
  star_scroll: {
    kind: 'scroll',
    value: 600,
    stack: 10,
    use: [
      { e: 'damageArea', radius: 256, dmg: 140, element: 'void' },
      { e: 'reveal', radius: 256 },
    ],
    cooldownTicks: SCROLL_COOLDOWN,
    unlockedBy: 'expert_scrolls',
  },
};

// ---------------------------------------------------------------------------
// The table
// ---------------------------------------------------------------------------

const SPECS: Record<ConsumableId, Spec> = { ...FOODS, ...POTIONS, ...SCROLLS };

/** Sprite domains differ by kind: `food_`, `potion_`, `scroll_`. */
function spriteOf(id: ConsumableId, kind: ConsumableDef['kind']): ConsumableDef['sprite'] {
  switch (kind) {
    case 'food':
      return `food_${id as FoodId}`;
    case 'potion':
      return `potion_${id as PotionId}`;
    case 'scroll':
      return `scroll_${id as ScrollId}`;
  }
}

function build(): Record<ConsumableId, ConsumableDef> {
  const out = {} as Record<ConsumableId, ConsumableDef>;
  for (const id of CONSUMABLE_IDS) {
    const s = SPECS[id];
    out[id] = {
      id,
      sprite: spriteOf(id, s.kind),
      kind: s.kind,
      value: s.value,
      stack: s.stack,
      use: s.use,
      cooldownTicks: s.cooldownTicks,
      unlockedBy: s.unlockedBy,
      name: t(`item.${id}.name`),
      desc: t(`item.${id}.desc`),
    };
  }
  return out;
}

/** Total over `ConsumableId`. */
export const CONSUMABLES: Record<ConsumableId, ConsumableDef> = build();

export function consumableDef(id: ConsumableId): ConsumableDef {
  return CONSUMABLES[id];
}
