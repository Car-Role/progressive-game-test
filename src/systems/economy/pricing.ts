/**
 * Every number the economy turns on, as pure functions.
 *
 * Prices, the market catalogue and the slot machine's payout distribution live
 * here rather than inside `EconomySystem` for one reason: this is exactly where an
 * exploit would live. "Sell high, buy low" only has to be wrong once, and by an
 * amount smaller than a rounding step, for a player to mint unbounded coins in an
 * afternoon. A pure function can be tested against adversarial stat blocks —
 * absurd `sellValue`, absurd `buyCost`, a value-1 item where rounding dominates —
 * which is not practical against a running simulation.
 *
 * The same argument applies to gambling: a house edge is only real if it is
 * provable, so the payout distribution is derived from `BALANCE.economy` rather
 * than hand-written, and a test integrates it over 100k trials.
 */

import { BALANCE } from '../../data/balance';
import { RESOURCES } from '../../data/resources';
import { CONSUMABLES } from '../../data/consumables';
import { ACCESSORIES } from '../../data/accessories';
import { TOOLS } from '../../data/tools';
import type { ItemId } from '../../data/ids';
import type { StatBlock } from '../../data/schema/effects';

// ---------------------------------------------------------------------------
// Base value
// ---------------------------------------------------------------------------

interface Valued {
  readonly value: number;
}

/**
 * Tables that declare a coin value, consulted in a fixed order.
 *
 * Typed loosely on purpose: four content tables with four different def shapes
 * agree on exactly one field, and a union of the four defs would couple this
 * module to all of them for no benefit.
 */
const VALUE_TABLES: readonly Readonly<Record<string, Valued | undefined>>[] = [
  RESOURCES as Record<string, Valued | undefined>,
  CONSUMABLES as Record<string, Valued | undefined>,
  ACCESSORIES as Record<string, Valued | undefined>,
  TOOLS as Record<string, Valued | undefined>,
];

/**
 * Base market value of an item, or 0.
 *
 * 0 is meaningful, not a fallback for missing data: key items, quest items and
 * archaeology finds declare no value because they are not tradeable, and a price
 * of 0 is what makes `Sell` refuse them without a second "is this sellable" list
 * to keep in step.
 */
export function itemValue(item: ItemId): number {
  for (const table of VALUE_TABLES) {
    const def = table[item];
    if (def !== undefined && Number.isFinite(def.value)) return Math.max(0, def.value);
  }
  return 0;
}

export const isTradeable = (item: ItemId): boolean => itemValue(item) > 0;

// ---------------------------------------------------------------------------
// Prices
// ---------------------------------------------------------------------------

/** Guard against a hostile or simply absurd stat block. */
const sane = (v: number, fallback: number): number => (Number.isFinite(v) && v > 0 ? v : fallback);

/**
 * What the market pays for one unit.
 *
 * `value * sellRatio * sellValue`. The `sellRatio` (< 1) versus `buyMarkup` (> 1)
 * gap IS the coin sink — every round trip through the market destroys coins, which
 * is what stops the economy inflating once automation is running.
 */
export function sellPrice(item: ItemId, stats: Pick<StatBlock, 'sellValue'>): number {
  const value = itemValue(item);
  if (value <= 0) return 0;
  const price = value * BALANCE.economy.sellRatio * sane(stats.sellValue, 1);
  // Floored at 1 so a tier-0 resource is worth *something*; rounding it to 0
  // would make wood unsellable and read as a bug.
  return Math.max(1, Math.round(price));
}

/**
 * What one unit costs to buy.
 *
 * `value * buyMarkup / buyCost` — `buyCost` divides because it is a scale stat
 * where "more" means "better for the player", the same direction as every other
 * `scale` stat in `STAT_META`.
 *
 * The final clamp is the anti-exploit, and it is the reason this function is
 * tested rather than trusted. The two formulas are independent, so a player who
 * stacks `sellValue` high and `buyCost` high can drive the sell price above the
 * buy price and then loop the market for unbounded coins. Rather than couple the
 * two stats — which would make one of them silently cap the other, invisible in
 * every tooltip — the buy price is held at least one coin above the sell price for
 * the same item. The spread can shrink to nothing, but it can never invert.
 */
export function buyPrice(item: ItemId, stats: Pick<StatBlock, 'buyCost' | 'sellValue'>): number {
  const value = itemValue(item);
  if (value <= 0) return 0;
  const price = (value * BALANCE.economy.buyMarkup) / sane(stats.buyCost, 1);
  return Math.max(Math.max(1, Math.round(price)), sellPrice(item, stats) + 1);
}

// ---------------------------------------------------------------------------
// Market stock
// ---------------------------------------------------------------------------

/**
 * What the market offers unprompted.
 *
 * Seeds plus the bulk basics: seeds because farming is otherwise unreachable
 * without a lucky forage, and basics because the market's job early on is to
 * unblock a build, not to be a shortcut past gathering. Everything else appears
 * because a player sold it — stock is a real inventory, so a co-op partner selling
 * their surplus stone genuinely stocks the shop.
 */
export const MARKET_CATALOGUE: readonly ItemId[] = [
  'beet_seed',
  'wheat_seed',
  'cotton_seed',
  'pumpkin_seed',
  'nightshade_seed',
  'wood',
  'stone',
  'fiber',
  'clay',
  'sand',
];

/** Ceiling per item, so restocking converges instead of accumulating forever. */
export const MARKET_STOCK_CAP = BALANCE.economy.marketStockPerRestock * 4;

/**
 * Ticks until the next restock.
 *
 * Deliberately brisk — a market that took minutes to refill was a documented
 * frustration with the game this one succeeds, so the cadence is a balance
 * constant rather than an emergent side effect, and `marketRestockSpeed` shortens
 * it multiplicatively.
 */
export function restockDelay(restockSpeed: number): number {
  return Math.max(1, Math.round(BALANCE.economy.marketRestockTicks / sane(restockSpeed, 1)));
}

// ---------------------------------------------------------------------------
// Banking
// ---------------------------------------------------------------------------

/**
 * Interest rate for one period.
 *
 * `adjacentBanks` is what makes bank placement a decision rather than a formality:
 * a lone bank pays the base rate, a cluster pays more, and the player has to spend
 * parcel space to get it. Additive in the neighbour count rather than
 * multiplicative, so a wall of banks scales linearly instead of exploding.
 */
export function interestRate(adjacentBanks: number, bankInterestStat: number): number {
  const neighbours = Math.max(0, Math.floor(adjacentBanks));
  const base = BALANCE.economy.bankInterestPerPeriod * (1 + BALANCE.economy.bankAdjacencyBonus * neighbours);
  const bonus = Number.isFinite(bankInterestStat) ? Math.max(0, bankInterestStat) : 0;
  return base + bonus;
}

export function interestOn(banked: number, rate: number): number {
  if (!(banked > 0) || !(rate > 0)) return 0;
  // Floored: the bank never pays a fraction of a coin, and rounding up would let
  // a 1-coin deposit earn 1 coin a period forever.
  return Math.floor(banked * rate);
}

// ---------------------------------------------------------------------------
// Gambling
// ---------------------------------------------------------------------------

/**
 * The payout ladder.
 *
 * `share` is the fraction of the total *return* delivered by that tier, not its
 * probability. Deriving probabilities from shares is what keeps the expected
 * value exactly `1 - edge` no matter how the ladder is retuned: add a x100 jackpot
 * with a 5% share and the edge does not move, only the variance does. Writing
 * probabilities directly would make every retune a fresh chance to hand the player
 * a positive-EV machine.
 */
export const GAMBLE_TIERS: readonly { readonly mult: number; readonly share: number }[] = [
  { mult: 2, share: 0.6 },
  { mult: 5, share: 0.3 },
  { mult: 25, share: 0.1 },
];

/**
 * The floor under the house edge.
 *
 * `gamblingLuck` moves the edge toward the player but can never cross zero. A
 * positive-EV slot machine is not a generous reward, it is an infinite coin
 * printer that makes every other economic decision irrelevant — so the clamp is
 * the design, not a safety net.
 */
export const MIN_HOUSE_EDGE = 0.01;

export function houseEdge(gamblingLuck: number): number {
  const luck = Number.isFinite(gamblingLuck) ? Math.max(0, gamblingLuck) : 0;
  return Math.max(MIN_HOUSE_EDGE, BALANCE.economy.slotMachineHouseEdge - luck);
}

/** Fraction of stakes returned to players over the long run. Always < 1. */
export const returnToPlayer = (gamblingLuck: number): number => 1 - houseEdge(gamblingLuck);

/**
 * Resolve one spin. Returns coins won — 0 is a loss, and the stake is not
 * refunded by this function; the caller has already taken it.
 *
 * `rand` is injected so the system can pass the shared-world stream and a test can
 * pass a scripted one.
 */
export function spin(bet: number, gamblingLuck: number, rand: () => number): number {
  const stake = Math.floor(bet);
  if (!(stake > 0)) return 0;
  const rtp = returnToPlayer(gamblingLuck);
  const roll = rand();
  let acc = 0;
  for (const tier of GAMBLE_TIERS) {
    // p = rtp * share / mult, so p * mult sums to rtp across the ladder.
    acc += (rtp * tier.share) / tier.mult;
    if (roll < acc) return Math.floor(stake * tier.mult);
  }
  return 0;
}

/** Analytic expected value per coin staked, ignoring integer rounding. Negative
 *  by construction; asserted against a 100k-trial simulation. */
export const expectedValuePerCoin = (gamblingLuck: number): number => returnToPlayer(gamblingLuck) - 1;
