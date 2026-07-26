/**
 * Tunable balance constants. INTEGRATOR-OWNED.
 *
 * Data agents reference `BALANCE.x` and request additions rather than editing
 * this file, so a dozen concurrent authors cannot fight over it.
 *
 * Everything here exists in one place because the tests assert the *curves*,
 * not the constants — "level 65 is reachable", "no biome is cheaper than the one
 * before it", "round 30 is survivable in best gear". That lets the numbers be
 * retuned freely without rewriting tests, which is the only way a balance pass
 * is affordable late in a build.
 *
 * The recurring theme is SOFT CAPS. Runaway exponential scaling in land price,
 * XP requirement and shrine cooldown is the single most cited reason players
 * abandoned the game this one succeeds, so every growth curve here goes linear
 * past a threshold rather than compounding forever.
 */

import { TICKS_PER_SECOND } from '../core/System';

const sec = (n: number): number => Math.round(n * TICKS_PER_SECOND);
const min = (n: number): number => sec(n * 60);

export const BALANCE = {
  // -------------------------------------------------------------------------
  // Progression
  // -------------------------------------------------------------------------
  xp: {
    base: 40,
    exponent: 1.42,
    flatPerLevel: 18,
    /** Beyond this level the requirement grows linearly, not exponentially. */
    linearAfter: 40,
  },

  /**
   * Land price.
   *
   * Per-biome bases differ so that expanding into a late biome is a decision
   * rather than a formality, but all of them flatten after `linearAfter`
   * purchases. Hard mode is a flat surcharge, not a steeper curve.
   */
  land: {
    growth: 1.28,
    linearAfter: 12,
    hardModeMultiplier: 1.25,
  },

  // -------------------------------------------------------------------------
  // Vitals
  // -------------------------------------------------------------------------
  player: {
    baseSpeed: 96,
    dashSpeed: 260,
    dashTicks: sec(0.18),
    dashCooldownTicks: sec(1.2),
    /** Energy per second while idle. Resting at a bed multiplies this. */
    energyRegenPerSec: 4,
    healthRegenPerSec: 0.5,
    /** Regen pauses this long after taking damage, so combat has stakes. */
    regenDelayTicks: sec(3),
    interactRange: 28,
    pickupRange: 22,
    /** Fraction of carried resources lost on death. */
    deathLossFraction: 0.5,
    respawnTicks: sec(2),
    /** Banked coins are exempt from the death penalty, which is what makes
     *  banking a meaningful decision rather than a formality. */
    deathLosesCoins: true,
  },

  // -------------------------------------------------------------------------
  // Combat
  // -------------------------------------------------------------------------
  combat: {
    attackCooldownTicks: sec(0.35),
    baseCritChance: 0.05,
    baseCritDamage: 1.5,
    knockbackForce: 140,
    invulnerableTicks: sec(0.6),
    /**
     * How far back the host will rewind enemy positions to test a client's
     * claimed hit. Bounded, because an unbounded window lets a lagging client
     * hit things that moved seconds ago.
     */
    lagCompensationTicks: sec(0.25),
    projectileLifetimeTicks: sec(3),
  },

  // -------------------------------------------------------------------------
  // World
  // -------------------------------------------------------------------------
  world: {
    /** A full day. Long enough that night is an event, short enough that
     *  night-only content is reachable in one session. */
    dayLengthTicks: min(12),
    /** Fraction of the day that is night. */
    nightFraction: 0.35,
    nodeRespawnTicks: min(3),
    dropLifetimeTicks: min(5),
    /** Nodes per land parcel at worldgen. */
    nodesPerLand: [10, 18] as const,
    enemiesPerLand: [2, 5] as const,
    /** Enemy respawn check period. */
    enemySpawnPeriodTicks: sec(20),
    maxEnemiesPerLand: 8,
    weatherCheckPeriodTicks: min(4),
    weatherChance: 0.3,
  },

  // -------------------------------------------------------------------------
  // Production & automation
  // -------------------------------------------------------------------------
  production: {
    /**
     * Structures tick in staggered buckets rather than all at once — 35
     * structure types across 49 parcels is a real performance cliff, and
     * staggering it was designed in rather than retrofitted.
     */
    staggerBuckets: 30,
    smeltTicks: sec(4),
    nuclearMultiplier: 2,
    /** Output items held before a structure stalls. */
    defaultBufferCap: 100,
    automationBasePeriodTicks: sec(6),
  },

  // -------------------------------------------------------------------------
  // Economy
  // -------------------------------------------------------------------------
  economy: {
    /** Sell price as a fraction of an item's listed value. */
    sellRatio: 0.6,
    buyMarkup: 1.5,
    /** Market restock period. Deliberately brisk — slow restocking was a
     *  documented frustration in the original. */
    marketRestockTicks: min(2),
    marketStockPerRestock: 5,
    bankInterestPerPeriod: 0.02,
    bankPeriodTicks: min(1),
    /** Adjacency bonus per neighbouring bank, granted by the Treasury skill. */
    bankAdjacencyBonus: 0.5,
    slotMachineHouseEdge: 0.08,
    walletValueBonusPerTier: 0.25,
  },

  // -------------------------------------------------------------------------
  // Shrines
  // -------------------------------------------------------------------------
  shrine: {
    baseCooldownTicks: min(5),
    growth: 1.15,
    /** The cap is the whole point; without it shrines become single-use. */
    cooldownCapTicks: min(20),
    buffDurationTicks: min(3),
  },

  // -------------------------------------------------------------------------
  // Void endgame
  // -------------------------------------------------------------------------
  void: {
    roundLengthTicks: min(2.5),
    /** Boss every N rounds. */
    bossEvery: 5,
    /** Per-round multiplicative scaling of enemy HP and damage. */
    hpScaling: 1.12,
    damageScaling: 1.08,
    baseEnemiesPerRound: 6,
    enemiesPerRoundGrowth: 1.15,
    /** Rounds to clear before prestige unlocks. */
    prestigeRound: 30,
  },

  // -------------------------------------------------------------------------
  // Prestige
  // -------------------------------------------------------------------------
  prestige: {
    /** Permanent multiplier gained per prestige, applied to yield and XP. */
    bonusPerLevel: 0.15,
    /** Enemy scaling per prestige, so each cycle is harder as well as richer. */
    difficultyPerLevel: 0.2,
  },

  // -------------------------------------------------------------------------
  // Archaeology pity
  // -------------------------------------------------------------------------
  archaeology: {
    defaultBaseChance: 0.02,
    defaultRampPerAttempt: 0.03,
    /** A guaranteed find by this many attempts, for every item. */
    defaultPityAt: 60,
  },

  // -------------------------------------------------------------------------
  // Persistence
  // -------------------------------------------------------------------------
  save: {
    /** Autosave debounce. The host also saves on significant state changes. */
    autosaveTicks: sec(15),
    /** Rolling backup slots, so one bad write cannot lose a world. */
    backupSlots: 3,
  },
} as const;

export type Balance = typeof BALANCE;
