/**
 * Accessories — the eight gear slots that are not a tool.
 *
 * Everything an accessory does is a `Modifier[]`, so gear, skills, perks and
 * potions all flow through the same aggregator and the same tooltip formatter.
 * There is no bespoke "backpack capacity" field anywhere; a backpack is
 * `inventorySlots +4` per tier and nothing else.
 *
 * Two features of the schema are exercised on purpose so the engine paths that
 * read them have real data behind them:
 *   - `when` — the Phoenix Feather's emergency mitigation only exists while the
 *     player is actually in danger, which is what makes it feel like a rescue
 *     rather than a passive.
 *   - `setWith`/`setBonus` — the Void Regalia, below.
 */

import type { AccessoryId, BackpackId, WalletId } from './ids';
import { ACCESSORY_IDS } from './ids';
import { BALANCE } from './balance';
import type { Modifier } from './schema/effects';
import type { AccessoryDef } from './schema/items';
import { t } from '../core/types';

const add = (stat: Modifier['stat'], value: number): Modifier => ({ stat, op: 'add', value });

/** The slots an accessory may occupy. The other five `GearSlot`s hold tools. */
export const ACCESSORY_SLOTS = [
  'backpack', 'wallet', 'gloves', 'boots', 'amulet', 'book', 'artifact', 'seal',
] as const satisfies readonly AccessoryDef['slot'][];

interface Spec {
  readonly slot: AccessoryDef['slot'];
  readonly tier: number;
  readonly value: number;
  readonly mods: readonly Modifier[];
  readonly when?: AccessoryDef['when'];
  readonly setWith?: readonly AccessoryId[];
  readonly setBonus?: readonly Modifier[];
  /** Present only for things that are found rather than crafted. */
  readonly source?: string;
}

// ---------------------------------------------------------------------------
// The Void Regalia
// ---------------------------------------------------------------------------

/**
 * A three-piece set: void wallet, void gloves, void boots.
 *
 * `setWith` is declared on all three so every tooltip can show the set and grey
 * out the missing pieces, but `setBonus` sits on exactly ONE member. That is not
 * an oversight: `collectSources` pushes a set bonus once per equipped member
 * that carries one, so putting the bonus on all three would apply it three
 * times. Anchoring it is the fix, and a test asserts the anchor is unique.
 */
const VOID_SET = ['wallet_void', 'gloves_void', 'boots_void'] as const satisfies readonly AccessoryId[];

function othersInVoidSet(self: AccessoryId): readonly AccessoryId[] {
  return VOID_SET.filter((id) => id !== self);
}

const VOID_SET_BONUS: readonly Modifier[] = [
  add('moveSpeed', 0.15),
  add('attackSpeed', 0.15),
  add('sellValue', 0.25),
  add('evasion', 0.05),
];

// ---------------------------------------------------------------------------
// Specs
// ---------------------------------------------------------------------------

/** +4 slots per tier, flat. The one stat a backpack is allowed to touch. */
const BACKPACK_SLOTS_PER_TIER = 4;

const BACKPACK_TIERS: readonly BackpackId[] = [
  'backpack_leather', 'backpack_cloth', 'backpack_steel', 'backpack_royal', 'backpack_robotic',
];

const WALLET_TIERS: readonly WalletId[] = ['wallet_leather', 'wallet_royal', 'wallet_void'];

function backpackSpec(id: BackpackId): Spec {
  const tier = BACKPACK_TIERS.indexOf(id);
  return {
    slot: 'backpack',
    tier,
    value: 200 * Math.pow(4, tier),
    mods: [add('inventorySlots', BACKPACK_SLOTS_PER_TIER * (tier + 1))],
  };
}

function walletSpec(id: WalletId): Spec {
  const tier = WALLET_TIERS.indexOf(id);
  const base: Spec = {
    slot: 'wallet',
    tier,
    value: 500 * Math.pow(6, tier),
    // BALANCE owns the per-tier figure so an economy pass is one number.
    mods: [add('sellValue', BALANCE.economy.walletValueBonusPerTier * (tier + 1))],
  };
  if (id !== 'wallet_void') return base;
  return { ...base, setWith: othersInVoidSet('wallet_void') };
}

const SPECS: Record<AccessoryId, Spec> = {
  // --- backpacks: inventory, nothing else ----------------------------------
  backpack_leather: backpackSpec('backpack_leather'),
  backpack_cloth: backpackSpec('backpack_cloth'),
  backpack_steel: backpackSpec('backpack_steel'),
  backpack_royal: backpackSpec('backpack_royal'),
  backpack_robotic: backpackSpec('backpack_robotic'),

  // --- wallets: sell value -------------------------------------------------
  wallet_leather: walletSpec('wallet_leather'),
  wallet_royal: walletSpec('wallet_royal'),
  wallet_void: walletSpec('wallet_void'),

  // --- gloves: how fast you swing -----------------------------------------
  gloves_leather: { slot: 'gloves', tier: 0, value: 300, mods: [add('attackSpeed', 0.1)] },
  gloves_steel: { slot: 'gloves', tier: 1, value: 2_400, mods: [add('attackSpeed', 0.2), add('knockback', 0.15)] },
  gloves_void: {
    slot: 'gloves',
    tier: 2,
    value: 26_000,
    mods: [add('attackSpeed', 0.35), add('critChance', 0.05)],
    setWith: othersInVoidSet('gloves_void'),
    setBonus: VOID_SET_BONUS,
  },

  // --- boots: how fast you move, and how often you are missed --------------
  boots_leather: { slot: 'boots', tier: 0, value: 300, mods: [add('moveSpeed', 0.1), add('evasion', 0.03)] },
  boots_steel: { slot: 'boots', tier: 1, value: 2_400, mods: [add('moveSpeed', 0.18), add('evasion', 0.06)] },
  boots_void: {
    slot: 'boots',
    tier: 2,
    value: 26_000,
    mods: [add('moveSpeed', 0.28), add('evasion', 0.1)],
    setWith: othersInVoidSet('boots_void'),
  },

  // --- amulets: raw gathering ----------------------------------------------
  amulet_copper: { slot: 'amulet', tier: 0, value: 400, mods: [add('gatherYield', 0.1)] },
  amulet_gold: { slot: 'amulet', tier: 1, value: 3_200, mods: [add('gatherYield', 0.2), add('gatherSpeed', 0.1)] },
  amulet_cosmic: {
    slot: 'amulet',
    tier: 2,
    value: 34_000,
    mods: [add('gatherYield', 0.35), add('gatherSpeed', 0.2), add('gemChance', 0.04)],
  },

  // --- books: pick a playstyle, not a tier ---------------------------------
  /** Books are deliberately side-grades of equal tier: the choice is what kind
   *  of run you want, not which number is bigger. */
  book_nature: {
    slot: 'book',
    tier: 0,
    value: 6_000,
    mods: [add('cropYield', 0.3), add('fishYield', 0.25), add('woodYield', 0.2)],
  },
  book_greed: {
    slot: 'book',
    tier: 0,
    value: 6_000,
    mods: [add('sellValue', 0.2), add('enemyCoinDrop', 0.3), add('gamblingLuck', 0.05)],
  },
  book_war: {
    slot: 'book',
    tier: 0,
    value: 6_000,
    mods: [add('attackDamage', 8), add('critChance', 0.08), add('lifesteal', 0.03)],
  },

  // --- artifacts: permanent passives, found rather than crafted ------------
  nerdy_glasses: {
    slot: 'artifact',
    tier: 0,
    value: 12_000,
    mods: [add('xpGain', 0.2)],
    source: 'source.big_chest',
  },
  vampyr_wings: {
    slot: 'artifact',
    tier: 0,
    value: 12_000,
    mods: [add('lifesteal', 0.1), add('moveSpeed', 0.08)],
    source: 'source.graveyard_puzzle',
  },
  aegis_shield: {
    slot: 'artifact',
    tier: 0,
    value: 12_000,
    mods: [add('damageReduction', 0.2), add('knockback', -0.2)],
    source: 'source.fire_puzzle',
  },
  /**
   * A survival artifact, not a stat stick. The mitigation and the regen only
   * exist below 30% health, so it reads as being pulled out of the fire rather
   * than as a flat +N that makes every fight duller.
   */
  phoenix_feather: {
    slot: 'artifact',
    tier: 0,
    value: 12_000,
    mods: [add('maxHealth', 40), add('damageReduction', 0.35), add('healthRegen', 4)],
    when: [{ c: 'healthBelow', frac: 0.3 }],
    source: 'source.winter_puzzle',
  },

  // --- seals: proof of completion, and paid like it ------------------------
  seal_ancient: {
    slot: 'seal',
    tier: 0,
    value: 20_000,
    mods: [add('gatherYield', 0.15), add('xpGain', 0.1)],
    source: 'source.dungeon_ancient',
  },
  seal_frozen: {
    slot: 'seal',
    tier: 0,
    value: 20_000,
    mods: [add('damageReduction', 0.1), add('moveSpeed', 0.1)],
    source: 'source.dungeon_frozen',
  },
  seal_fire: {
    slot: 'seal',
    tier: 0,
    value: 20_000,
    mods: [add('attackDamage', 10), add('critDamage', 0.25)],
    source: 'source.dungeon_fire',
  },
  seal_skull: {
    slot: 'seal',
    tier: 0,
    value: 20_000,
    mods: [add('enemyDropRate', 0.3), add('lifesteal', 0.05)],
    source: 'source.dungeon_skull',
  },
  seal_galaxy: {
    slot: 'seal',
    tier: 1,
    value: 60_000,
    mods: [add('potionPotency', 0.3), add('scrollPotency', 0.3), add('buffDuration', 0.25)],
    source: 'source.galaxy_puzzles',
  },
  seal_museum: {
    slot: 'seal',
    tier: 1,
    value: 60_000,
    mods: [add('sellValue', 0.3), add('archaeologyChance', 0.05), add('digYield', 0.25)],
    source: 'source.museum',
  },
};

// ---------------------------------------------------------------------------
// The table
// ---------------------------------------------------------------------------

function build(): Record<AccessoryId, AccessoryDef> {
  const out = {} as Record<AccessoryId, AccessoryDef>;
  for (const id of ACCESSORY_IDS) {
    const s = SPECS[id];
    out[id] = {
      id,
      sprite: `item_${id}`,
      slot: s.slot,
      tier: s.tier,
      value: s.value,
      mods: s.mods,
      when: s.when,
      setWith: s.setWith,
      setBonus: s.setBonus,
      source: s.source === undefined ? undefined : t(s.source),
      name: t(`item.${id}.name`),
      desc: t(`item.${id}.desc`),
    };
  }
  return out;
}

/** Total over `AccessoryId`. */
export const ACCESSORIES: Record<AccessoryId, AccessoryDef> = build();

export function accessoryDef(id: AccessoryId): AccessoryDef {
  return ACCESSORIES[id];
}
