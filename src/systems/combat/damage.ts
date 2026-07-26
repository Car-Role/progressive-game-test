/**
 * Damage arithmetic. Pure, and deliberately shared by three call sites.
 *
 * A melee swing (CombatSystem), a rod blast (CombatSystem) and a projectile
 * impact (ProjectileSystem) must all produce the SAME number from the same
 * inputs, on the host and on every client. The usual failure is three
 * near-identical formulas that agree until one of them is retuned; here there
 * is one formula, it takes everything it needs as arguments, and it touches no
 * state — so a test can pin it without booting a world.
 *
 * The RNG discipline matters as much as the formula. `computeDamage` draws
 * EXACTLY ONE float, always, whether or not the hit crits. Drawing
 * conditionally would make the shared stream diverge the first time two peers
 * disagreed about a crit, and a stream divergence is a whole-world desync
 * rather than one wrong number.
 */

import type { Element, Modifier } from '../../data/schema/effects';
import type { BossDef, EnemyDef } from '../../data/schema/world';
import type { Rng } from '../../core/Rng';

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

/** The slice of a `StatBlock` that damage depends on. Narrowed so that a caller
 *  without a full player (a trap, a boss) can still use this function. */
export interface AttackerStats {
  readonly attackDamage: number;
  readonly critChance: number;
  readonly critDamage: number;
}

/**
 * Structurally satisfied by `WeaponDef`, and by the scratch object
 * ProjectileSystem reuses for every impact. Declared structurally rather than
 * as `WeaponDef` so a projectile in flight — which has a damage number and an
 * element but no tier, chain or recipe — is a first-class caller.
 */
export interface WeaponLike {
  readonly damage: number;
  readonly behavior: { readonly element: Element };
}

/** Structurally satisfied by `EnemyDef`. `null` for a player target, which has
 *  no element and is mitigated by `playerDamageTaken` instead. */
export interface TargetLike {
  readonly element: Element;
}

export interface DamageOutcome {
  readonly amount: number;
  readonly crit: boolean;
}

// ---------------------------------------------------------------------------
// Elements
// ---------------------------------------------------------------------------

/**
 * What each element is strong against.
 *
 * A table rather than a matrix: every unlisted pairing is neutral, and an
 * element hitting itself is resisted. Keeping the exceptional cases explicit
 * means adding a seventh element is one line, not thirty-six.
 */
const STRONG_AGAINST: Readonly<Record<Element, readonly Element[]>> = {
  physical: [],
  fire: ['ice', 'necro'],
  ice: ['fire'],
  thunder: ['void'],
  necro: ['physical'],
  void: ['necro', 'thunder'],
};

export const ELEMENT_STRONG_MULTIPLIER = 1.5;
export const ELEMENT_RESIST_MULTIPLIER = 0.5;

export function elementMultiplier(attack: Element, target: Element | undefined): number {
  if (target === undefined) return 1;
  if (attack === target) return ELEMENT_RESIST_MULTIPLIER;
  return STRONG_AGAINST[attack].includes(target) ? ELEMENT_STRONG_MULTIPLIER : 1;
}

// ---------------------------------------------------------------------------
// computeDamage
// ---------------------------------------------------------------------------

/**
 * Resolve one hit.
 *
 * Order is fixed: (weapon base + flat attack damage) -> crit -> element -> round.
 * Crit before the element multiplier so that a resisted crit still reads as a
 * crit to the player, rather than landing on the same number as a neutral
 * normal hit and looking like the crit was swallowed.
 */
export function computeDamage(
  attacker: AttackerStats,
  weapon: WeaponLike,
  target: TargetLike | null,
  rng: Rng,
): DamageOutcome {
  // Drawn unconditionally — see the RNG discipline note at the top of the file.
  const roll = rng.float();
  const crit = roll < attacker.critChance;

  let amount = weapon.damage + attacker.attackDamage;
  if (crit) amount *= attacker.critDamage;
  amount *= elementMultiplier(weapon.behavior.element, target?.element);

  // A landed hit always takes at least one point. A hit that visibly connects
  // and removes nothing reads as a broken hitbox, not as a resistance.
  return { amount: Math.max(1, Math.round(amount)), crit };
}

/**
 * Damage a player actually takes, after evasion and reduction.
 *
 * Also draws exactly one float, for the same reason `computeDamage` does.
 * Returns 0 on an evade, which the caller renders as a miss.
 */
export function playerDamageTaken(
  raw: number,
  defender: { readonly evasion: number; readonly damageReduction: number },
  rng: Rng,
): number {
  const roll = rng.float();
  if (roll < defender.evasion) return 0;
  const reduced = raw * (1 - Math.min(0.9, Math.max(0, defender.damageReduction)));
  return Math.max(1, Math.round(reduced));
}

// ---------------------------------------------------------------------------
// Enemy & boss stats
// ---------------------------------------------------------------------------

/**
 * An enemy's resolved combat numbers at a given boss phase.
 *
 * Enemies carry no stat block in state — only a `phase` index — so this is
 * recomputed from (definition, phase) wherever it is needed. That is the point:
 * two peers that agree on the phase index cannot disagree about the numbers,
 * and a host migration needs to transfer nothing.
 */
export interface EnemyStats {
  /** Multiplier on `AiProfile.speed`. */
  readonly moveSpeed: number;
  readonly attackDamage: number;
  /** Divides `attackPeriodTicks`. */
  readonly attackSpeed: number;
  /** Tiles, matching `AiProfile.attackRange`. */
  readonly attackRange: number;
  readonly damageReduction: number;
  readonly lifesteal: number;
  readonly projectileCount: number;
  readonly projectileSpeed: number;
}

const NEUTRAL_KEYS = ['moveSpeed', 'attackSpeed', 'projectileCount', 'projectileSpeed'] as const;

type MutableEnemyStats = { -readonly [K in keyof EnemyStats]: EnemyStats[K] };

/**
 * Memoised because `enemyStats` is called for every enemy every tick and the
 * answer depends only on immutable data tables. Keyed by `id:phase`, so the map
 * is bounded by (22 enemies x 5 phases) and never grows with entity count.
 */
const STATS_CACHE = new Map<string, EnemyStats>();

function isBossDef(def: EnemyDef): def is BossDef {
  return def.isBoss === true && Array.isArray((def as BossDef).phases);
}

function applyMod(out: MutableEnemyStats, m: Modifier, mul: Partial<MutableEnemyStats>): void {
  // Only the keys an enemy actually reads are honoured. A boss phase declaring
  // `gatherYield` is data noise, not an error worth throwing over mid-fight.
  const key = m.stat as keyof EnemyStats;
  if (!(key in out)) return;
  switch (m.op) {
    case 'add':
      out[key] += m.value;
      break;
    case 'mul':
      mul[key] = (mul[key] ?? 1) * m.value;
      break;
    case 'min':
      out[key] = Math.max(out[key], m.value);
      break;
    case 'max':
      out[key] = Math.min(out[key], m.value);
      break;
    case 'set':
      out[key] = m.value;
      break;
  }
}

/**
 * Stats for `def` having entered phases 1..`phase`.
 *
 * Phase 0 is the opening phase and carries no mods by convention, so a regular
 * enemy (always phase 0) resolves to its declared numbers.
 */
export function enemyStats(def: EnemyDef, phase: number): EnemyStats {
  const key = `${def.id}:${phase}`;
  const cached = STATS_CACHE.get(key);
  if (cached !== undefined) return cached;

  const out: MutableEnemyStats = {
    moveSpeed: 1,
    attackDamage: def.damage,
    attackSpeed: 1,
    attackRange: def.ai.attackRange,
    damageReduction: 0,
    lifesteal: 0,
    projectileCount: 1,
    projectileSpeed: 1,
  };
  const mul: Partial<MutableEnemyStats> = {};

  if (isBossDef(def)) {
    const top = Math.min(phase, def.phases.length - 1);
    for (let i = 0; i <= top; i++) {
      const p = def.phases[i];
      if (p === undefined) continue;
      for (const m of p.mods) applyMod(out, m, mul);
    }
  }

  // Same phase order as `aggregate`: every add, then every mul. Mixing them
  // would make the result depend on declaration order.
  for (const k of Object.keys(mul) as (keyof EnemyStats)[]) {
    const f = mul[k];
    if (f !== undefined) out[k] *= f;
  }
  for (const k of NEUTRAL_KEYS) {
    if (!(out[k] > 0)) out[k] = 0;
  }

  const frozen: EnemyStats = out;
  STATS_CACHE.set(key, frozen);
  return frozen;
}

/**
 * The highest phase index `def` should be in at `hpFrac`, given it is currently
 * in `from`.
 *
 * Returns `from` when no threshold has been crossed. Callers step one phase at
 * a time toward this value so that a single hit spanning two thresholds fires
 * both phase changes, in order — the alternative (jumping straight to the final
 * phase) silently skips a summon wave and reads as a boss that "forgot" to
 * escalate.
 */
export function bossPhaseFor(def: EnemyDef, hpFrac: number, from: number): number {
  if (!isBossDef(def)) return from;
  let phase = from;
  while (phase + 1 < def.phases.length) {
    const next = def.phases[phase + 1];
    if (next === undefined || hpFrac > next.atHealthFrac) break;
    phase++;
  }
  return phase;
}

/** Test seam: the memo is pure data, but a balance test that mutates a def
 *  needs a way to invalidate it. */
export function _clearEnemyStatsCache(): void {
  STATS_CACHE.clear();
}
