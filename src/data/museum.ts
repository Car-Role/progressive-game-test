/**
 * The museum: 8 donation bundles and the 10 archaeology finds.
 *
 * ARCHAEOLOGY PITY IS THE HEADLINE FIX HERE.
 *
 * The game this one succeeds shipped archaeology items at rates below 0.01%,
 * which was widely and correctly called indefensible: a player could dig for
 * a real-world week and be no closer, with no feedback that they were making
 * progress, because they were not. The model below replaces that with three
 * numbers per item:
 *
 *   chance(k) = baseChance * (1 + rampPerAttempt * k)   for attempt k
 *   guaranteed grant at k = pityAt
 *
 * The ramp means every failed dig measurably improves the next one, and
 * `pityAt` is a hard ceiling — finite, small, and reachable in one session.
 * Because it is pure arithmetic over a per-player counter it is Monte-Carlo
 * testable, and `content.test.ts` does exactly that: 5000 simulated players per
 * item, asserting 100% acquisition by `pityAt` and a mean well under it.
 *
 * Values are set so the mean sits roughly a third of the way to the pity
 * ceiling. That is deliberate: pity should be the floor under a bad streak, not
 * the expected path. If the mean crept up toward `pityAt` the mechanic would be
 * a fixed-length grind wearing a luck costume.
 */

import type { ArchaeologyItemId, BundleId } from './ids';
import type { ArchaeologyDef, BundleDef } from './schema/content';
import { t } from '../core/types';

// ---------------------------------------------------------------------------
// Bundles
// ---------------------------------------------------------------------------

/**
 * Slots are plain `ItemId[]`. A bundle is complete when every slot has been
 * filled, and donating is the same `grantRewards` path as a quest or a puzzle.
 */
export const BUNDLES: Record<BundleId, BundleDef> = {
  bundle_foraging: {
    id: 'bundle_foraging',
    name: t('bundle.foraging.name'),
    desc: t('bundle.foraging.desc'),
    icon: 'icon_foraging',
    slots: ['wood', 'fiber', 'berries', 'flowers', 'cactus_fruit'],
    rewards: [
      { r: 'coins', n: 400 },
      { r: 'xp', n: 200 },
      { r: 'item', item: 'axe_iron', n: 1 },
    ],
  },
  bundle_mining: {
    id: 'bundle_mining',
    name: t('bundle.mining.name'),
    desc: t('bundle.mining.desc'),
    icon: 'icon_mining',
    slots: ['stone', 'coal', 'copper_ore', 'iron_ore', 'gold_ore', 'mithril_ore'],
    rewards: [
      { r: 'coins', n: 900 },
      { r: 'xp', n: 350 },
      { r: 'item', item: 'pickaxe_crystal', n: 1 },
    ],
  },
  bundle_farming: {
    id: 'bundle_farming',
    name: t('bundle.farming.name'),
    desc: t('bundle.farming.desc'),
    icon: 'icon_farming',
    slots: ['beet', 'wheat', 'cotton', 'pumpkin', 'nightshade'],
    rewards: [
      { r: 'coins', n: 700 },
      { r: 'xp', n: 300 },
      { r: 'unlockRecipe', recipe: 'build_sprinkler' },
    ],
  },
  bundle_building: {
    id: 'bundle_building',
    name: t('bundle.building.name'),
    desc: t('bundle.building.desc'),
    icon: 'icon_architecture',
    slots: ['brick', 'glass', 'plank', 'steel_bar', 'electronics'],
    rewards: [
      { r: 'coins', n: 1100 },
      { r: 'xp', n: 400 },
      { r: 'unlockRecipe', recipe: 'build_lighthouse' },
    ],
  },
  bundle_cooking: {
    id: 'bundle_cooking',
    name: t('bundle.cooking.name'),
    desc: t('bundle.cooking.desc'),
    icon: 'icon_cooking',
    slots: ['bread', 'cooked_fish', 'berry_pie', 'pumpkin_soup', 'cheese'],
    rewards: [
      { r: 'coins', n: 800 },
      { r: 'xp', n: 320 },
      { r: 'maxHealth', n: 10 },
    ],
  },
  bundle_alchemy: {
    id: 'bundle_alchemy',
    name: t('bundle.alchemy.name'),
    desc: t('bundle.alchemy.desc'),
    icon: 'icon_alchemy',
    slots: ['healing_potion', 'energy_potion', 'wisdom_draught', 'liquid_luck', 'mandragora'],
    rewards: [
      { r: 'coins', n: 1400 },
      { r: 'xp', n: 500 },
      { r: 'skillPoint', n: 1 },
    ],
  },
  bundle_trapping: {
    id: 'bundle_trapping',
    name: t('bundle.trapping.name'),
    desc: t('bundle.trapping.desc'),
    icon: 'icon_hunting',
    slots: ['jelly', 'bone', 'demon_horn', 'ectoplasm', 'void_shard'],
    rewards: [
      { r: 'coins', n: 1800 },
      { r: 'xp', n: 650 },
      { r: 'item', item: 'book_war', n: 1 },
    ],
  },
  bundle_archaeology: {
    id: 'bundle_archaeology',
    name: t('bundle.archaeology.name'),
    desc: t('bundle.archaeology.desc'),
    icon: 'icon_feat_museum_complete',
    slots: ['fossil', 'sphinx', 'frozen_relic', 'dino_egg', 'kapala'],
    rewards: [
      { r: 'item', item: 'seal_museum', n: 1 },
      { r: 'coins', n: 3000 },
      { r: 'xp', n: 1200 },
      { r: 'feat', feat: 'feat_museum_complete' },
    ],
  },
};

// ---------------------------------------------------------------------------
// Archaeology
// ---------------------------------------------------------------------------

export const ARCHAEOLOGY: Record<ArchaeologyItemId, ArchaeologyDef> = {
  fossil: {
    id: 'fossil',
    name: t('archaeology.fossil.name'),
    desc: t('archaeology.fossil.desc'),
    sprite: 'item_fossil',
    source: 'dig',
    biomes: ['grass', 'desert', 'winter', 'graveyard'],
    baseChance: 0.06,
    rampPerAttempt: 0.05,
    pityAt: 30,
    value: 120,
  },
  sphinx: {
    id: 'sphinx',
    name: t('archaeology.sphinx.name'),
    desc: t('archaeology.sphinx.desc'),
    sprite: 'item_sphinx',
    source: 'dig',
    biomes: ['desert'],
    baseChance: 0.03,
    rampPerAttempt: 0.04,
    pityAt: 50,
    value: 260,
  },
  frozen_relic: {
    id: 'frozen_relic',
    name: t('archaeology.frozen_relic.name'),
    desc: t('archaeology.frozen_relic.desc'),
    sprite: 'item_frozen_relic',
    source: 'dig',
    biomes: ['winter'],
    baseChance: 0.03,
    rampPerAttempt: 0.04,
    pityAt: 50,
    value: 260,
  },
  dino_egg: {
    id: 'dino_egg',
    name: t('archaeology.dino_egg.name'),
    desc: t('archaeology.dino_egg.desc'),
    sprite: 'item_dino_egg',
    source: 'dig',
    biomes: ['grass', 'desert'],
    baseChance: 0.02,
    rampPerAttempt: 0.03,
    pityAt: 60,
    value: 400,
  },
  kapala: {
    id: 'kapala',
    name: t('archaeology.kapala.name'),
    desc: t('archaeology.kapala.desc'),
    sprite: 'item_kapala',
    source: 'dig',
    biomes: ['graveyard'],
    baseChance: 0.025,
    rampPerAttempt: 0.035,
    pityAt: 55,
    value: 340,
  },
  anchor: {
    id: 'anchor',
    name: t('archaeology.anchor.name'),
    desc: t('archaeology.anchor.desc'),
    sprite: 'item_anchor',
    source: 'fish',
    biomes: ['grass', 'desert', 'winter', 'graveyard', 'fire'],
    baseChance: 0.05,
    rampPerAttempt: 0.04,
    pityAt: 35,
    value: 150,
  },
  skeleton_fish: {
    id: 'skeleton_fish',
    name: t('archaeology.skeleton_fish.name'),
    desc: t('archaeology.skeleton_fish.desc'),
    sprite: 'item_skeleton_fish',
    source: 'fish',
    biomes: ['graveyard'],
    baseChance: 0.03,
    rampPerAttempt: 0.03,
    pityAt: 55,
    value: 280,
  },
  sunken_ankh: {
    id: 'sunken_ankh',
    name: t('archaeology.sunken_ankh.name'),
    desc: t('archaeology.sunken_ankh.desc'),
    sprite: 'item_sunken_ankh',
    source: 'fish',
    biomes: ['desert'],
    baseChance: 0.025,
    rampPerAttempt: 0.03,
    pityAt: 60,
    value: 320,
  },
  lava_eel: {
    id: 'lava_eel',
    name: t('archaeology.lava_eel.name'),
    desc: t('archaeology.lava_eel.desc'),
    sprite: 'item_lava_eel',
    source: 'fish',
    biomes: ['fire'],
    baseChance: 0.02,
    rampPerAttempt: 0.03,
    pityAt: 65,
    value: 480,
  },
  krakens_eye: {
    id: 'krakens_eye',
    name: t('archaeology.krakens_eye.name'),
    desc: t('archaeology.krakens_eye.desc'),
    sprite: 'item_krakens_eye',
    source: 'fish',
    /**
     * The rarest find in the game, and still guaranteed inside 80 casts. "The
     * rarest thing" and "an unbounded time sink" are not the same design, and
     * conflating them is what produced the original's sub-0.01% rates.
     */
    biomes: ['void', 'fire'],
    baseChance: 0.015,
    rampPerAttempt: 0.025,
    pityAt: 80,
    value: 700,
  },
};

/**
 * Per-attempt chance for the k-th qualifying attempt (0-based), including the
 * pity guarantee. Exported so the loot roll and the test share one definition
 * of the curve — a pity model asserted against a re-implementation of itself
 * would prove nothing.
 */
export function archaeologyChance(def: ArchaeologyDef, attempt: number): number {
  if (attempt >= def.pityAt) return 1;
  const p = def.baseChance * (1 + def.rampPerAttempt * attempt);
  return p < 0 ? 0 : p > 1 ? 1 : p;
}
