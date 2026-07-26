/**
 * The enemy behaviour tree, as one pure state machine.
 *
 * Sixteen enemies and six bosses share this function. `AiProfile` tunes it;
 * `AiProfile.kind` selects between the handful of places where the archetypes
 * genuinely differ (a charger does not stop at contact, a ranged enemy kites, a
 * stationary one never moves). Sixteen bespoke AI classes would be sixteen
 * places for the same bug, and none of them would be testable without a world.
 *
 * Three properties are deliberate and load-bearing:
 *
 *  1. PURE. No state, no store, no RNG, no clock — everything arrives as
 *     arguments. A test can drive an enemy through idle -> wander -> chase ->
 *     attack -> flee with four object literals.
 *
 *  2. NO RANDOMNESS AT ALL. Wandering needs a heading, and the obvious source
 *     is `ctx.rng()`. That would make the shared RNG stream advance once per
 *     enemy per tick, so spawning one extra enemy would shift every later loot
 *     roll in the world. Instead the caller derives `wanderAngle` from a hash of
 *     (enemy id, wander phase): still deterministic on every peer, but the
 *     shared stream is untouched by AI entirely.
 *
 *  3. ALLOCATION-FREE. `decide` writes into a caller-owned `AiDecision` and the
 *     caller reuses one `AiInput`. This runs per enemy per tick, so a fresh
 *     result object per call would be the dominant garbage in the simulation.
 */

import type { AiProfile } from '../../data/schema/world';
import type { EntityId, Vec2 } from '../../core/types';
import { TILE_SIZE } from '../../data/ids';

/** Mirrors `EnemyEntity.ai`. Assigned straight onto the entity by the system,
 *  so a divergence between the two unions is a compile error there. */
export type AiState = 'idle' | 'wander' | 'chase' | 'attack' | 'flee' | 'stunned';

/**
 * How long one wander heading is held.
 *
 * Two seconds: short enough that an enemy does not march off in one direction,
 * long enough that it reads as an animal ambling rather than vibrating. Because
 * the heading is a function of `floor(tick / this)`, every peer changes heading
 * on the same tick without exchanging anything.
 */
export const WANDER_PERIOD_TICKS = 40;

/** Wandering is a stroll, not a sprint. Also keeps `stepMove` from normalising
 *  the vector, which is how a fractional intent becomes a fractional speed. */
const WANDER_SPEED_FRAC = 0.45;

/**
 * A ranged enemy backs off when the player closes inside this fraction of its
 * attack range, which is what turns "shoot the archer" into an approach problem
 * rather than a walk-up.
 */
const KITE_FRACTION = 0.5;

/** Below this the direction to a target is meaningless and normalising it
 *  produces NaN, which would silently poison the entity's position. */
const EPSILON = 1e-6;

export interface AiTarget {
  id: EntityId;
  x: number;
  y: number;
}

/**
 * Everything the machine reads. Mutable on purpose: the system owns one
 * instance and rewrites its fields per enemy.
 */
export interface AiInput {
  profile: AiProfile;
  state: AiState;
  x: number;
  y: number;
  /** Where the enemy was spawned. Leashing and wandering are relative to it. */
  spawnX: number;
  spawnY: number;
  /** 0..1. Drives `fleeBelow`. */
  hpFrac: number;
  /** Nearest eligible player, or null when none is in range. */
  target: AiTarget | null;
  tick: number;
  nextAttackAt: number;
  /** Attack reach in world px, after boss-phase `attackRange` mods. Passed
   *  resolved rather than recomputed here so the machine stays profile-only. */
  attackRangePx: number;
  /** Deterministic wander heading in radians. See the RNG note at the top. */
  wanderAngle: number;
}

export interface AiDecision {
  /** Axis intent, each -1..1, fed straight to `stepMove`. */
  move: Vec2;
  /** Non-null when the enemy should attack this target THIS tick. */
  attack: EntityId | null;
  nextState: AiState;
}

/** A reusable decision buffer. One per system instance. */
export function newDecision(): AiDecision {
  return { move: { x: 0, y: 0 }, attack: null, nextState: 'idle' };
}

/**
 * Resolve one enemy's intent for one tick.
 *
 * Priority order, highest first: stun, flee, leash, engage, wander. Flee
 * outranks leash so a wounded enemy dragged out of its territory runs from the
 * player rather than back through them; leash outranks engagement so a player
 * cannot train a whole parcel across the map.
 */
export function decide(i: AiInput, out: AiDecision): void {
  const p = i.profile;
  out.attack = null;
  out.move.x = 0;
  out.move.y = 0;

  // A stunned enemy spends exactly one tick stunned and then re-evaluates.
  // Knockback displacement is integrated by the caller from `vx/vy`, so the
  // state only has to suppress this tick's decision — and it must clear itself,
  // or an enemy knocked back once would never act again.
  if (i.state === 'stunned') {
    out.nextState = 'idle';
    return;
  }

  const mobile = p.kind !== 'stationary' && p.speed > 0;
  const aggroPx = p.aggroRange * TILE_SIZE;
  const leashPx = p.leashRange * TILE_SIZE;

  const dsx = i.x - i.spawnX;
  const dsy = i.y - i.spawnY;
  const spawnDist = Math.hypot(dsx, dsy);

  const t = i.target;
  const dtx = t === null ? 0 : t.x - i.x;
  const dty = t === null ? 0 : t.y - i.y;
  const targetDist = t === null ? Number.POSITIVE_INFINITY : Math.hypot(dtx, dty);

  if (p.fleeBelow > 0 && i.hpFrac < p.fleeBelow) {
    out.nextState = 'flee';
    if (mobile && t !== null && targetDist > EPSILON) {
      out.move.x = -dtx / targetDist;
      out.move.y = -dty / targetDist;
    }
    return;
  }

  // Dragged past the leash: come home. Returning is a `wander`, not a `chase`,
  // because the enemy is no longer acting on a target.
  if (mobile && leashPx > 0 && spawnDist > leashPx && spawnDist > EPSILON) {
    out.nextState = 'wander';
    out.move.x = -dsx / spawnDist;
    out.move.y = -dsy / spawnDist;
    return;
  }

  if (t !== null && targetDist <= aggroPx) {
    if (targetDist <= i.attackRangePx) {
      out.nextState = 'attack';
      // Cadence is a tick comparison, not a countdown, so it survives a save,
      // a host migration and a paused tab without drifting.
      if (i.tick >= i.nextAttackAt) out.attack = t.id;
      if (mobile && targetDist > EPSILON) {
        if (p.kind === 'charger') {
          // A charger keeps closing while it gores. Stopping at contact range is
          // what makes the other melee archetypes readable, and is exactly the
          // thing a charger is supposed to violate.
          out.move.x = dtx / targetDist;
          out.move.y = dty / targetDist;
        } else if (p.kind === 'ranged' && targetDist < i.attackRangePx * KITE_FRACTION) {
          out.move.x = -dtx / targetDist;
          out.move.y = -dty / targetDist;
        }
      }
      return;
    }

    if (!mobile) {
      // A turret cannot close the gap, so it waits rather than pretending to
      // chase — which would leave it permanently in `chase` and defeat the
      // caller's idle bail-out.
      out.nextState = 'idle';
      return;
    }
    out.nextState = 'chase';
    if (targetDist > EPSILON) {
      out.move.x = dtx / targetDist;
      out.move.y = dty / targetDist;
    }
    return;
  }

  if (!mobile) {
    out.nextState = 'idle';
    return;
  }

  out.nextState = 'wander';
  // Steer home before the leash rather than at it: pushing into a hard limit
  // makes an enemy jitter on the boundary for as long as the heading points out.
  if (leashPx > 0 && spawnDist > leashPx * 0.8 && spawnDist > EPSILON) {
    out.move.x = -dsx / spawnDist;
    out.move.y = -dsy / spawnDist;
    return;
  }
  out.move.x = Math.cos(i.wanderAngle) * WANDER_SPEED_FRAC;
  out.move.y = Math.sin(i.wanderAngle) * WANDER_SPEED_FRAC;
}

/**
 * Does this profile attack by launching something?
 *
 * Derived from the presence of a `projectile` in the data rather than from
 * `kind`, because `summoner` covers both the Slime King (melee) and the Void
 * Sovereign (ranged), and `ranged` bosses and `stationary` turrets both shoot.
 */
export function firesProjectiles(p: AiProfile): boolean {
  return p.projectile !== undefined;
}
