/**
 * The movement stepper. Pure, and deliberately shared.
 *
 * Client-side prediction only works if the client and the host compute the SAME
 * position from the same input. The usual failure is two implementations that
 * agree until they don't — a slightly different collision epsilon, a different
 * order of axis resolution — after which the client is corrected every few
 * frames and the player feels a rubber band.
 *
 * So there is exactly one implementation, it takes everything it needs as
 * arguments, and it touches no state. `PredictionSystem` runs it optimistically
 * against local input; `MovementSystem` runs it authoritatively on the host; a
 * test runs it 300 times on both paths and asserts they land within a pixel.
 */

import type { Dir, Vec2 } from '../../core/types';
import { LAND_GRID_SIZE, LAND_TILE_SPAN, TILE_SIZE } from '../../data/ids';

/** World extent in pixels. Players cannot leave the 7x7 grid. */
const WORLD_PX = LAND_GRID_SIZE * LAND_TILE_SPAN * TILE_SIZE;

/**
 * Collision radius, slightly under half a tile.
 *
 * Under, not exactly half: a radius of exactly 8 makes a player moving along a
 * wall catch on every tile seam because the float comparison alternates. The
 * shortfall is invisible and removes the whole class of problem.
 */
export const PLAYER_RADIUS = 6;

export interface MoveInput {
  /** Axis intent, each -1..1. Not a position — sending positions lets a client
   *  teleport, sending intent lets the host validate speed. */
  dx: number;
  dy: number;
  /** Milliseconds this input covers. Clamped by the caller. */
  dtMs: number;
}

export interface MoveResult {
  x: number;
  y: number;
  facing: Dir;
  /** True if the step was blocked on either axis; drives a footstep/bump sound. */
  blocked: boolean;
  /** Pixels actually travelled, for the distance stat and step SFX cadence. */
  travelled: number;
}

/** Blocking test, supplied by the caller so the stepper stays state-free. */
export type SolidAt = (tx: number, ty: number) => boolean;

/**
 * Normalise diagonal input.
 *
 * Without this, holding two directions is ~41% faster than one — a bug players
 * discover immediately and then feel obliged to exploit.
 */
export function normalizeInput(dx: number, dy: number): Vec2 {
  const len = Math.hypot(dx, dy);
  if (len <= 1e-6) return { x: 0, y: 0 };
  if (len <= 1) return { x: dx, y: dy };
  return { x: dx / len, y: dy / len };
}

/**
 * Facing from input, with a deliberate vertical bias.
 *
 * On an exact diagonal something has to win. Vertical is chosen because the
 * sprite sheets have distinct up/down art but mirror left/right, so a wrong
 * vertical guess is more visible than a wrong horizontal one.
 */
export function facingFrom(dx: number, dy: number, current: Dir): Dir {
  if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return current;
  if (Math.abs(dy) >= Math.abs(dx)) return dy < 0 ? 'up' : 'down';
  return dx < 0 ? 'left' : 'right';
}

/** Does a circle at (x,y) overlap any solid tile? */
function collides(x: number, y: number, solid: SolidAt): boolean {
  const minTx = Math.floor((x - PLAYER_RADIUS) / TILE_SIZE);
  const maxTx = Math.floor((x + PLAYER_RADIUS) / TILE_SIZE);
  const minTy = Math.floor((y - PLAYER_RADIUS) / TILE_SIZE);
  const maxTy = Math.floor((y + PLAYER_RADIUS) / TILE_SIZE);
  for (let ty = minTy; ty <= maxTy; ty++) {
    for (let tx = minTx; tx <= maxTx; tx++) {
      if (solid(tx, ty)) return true;
    }
  }
  return false;
}

/**
 * Longest distance resolved in one collision test.
 *
 * Must be under the player radius, or a fast step can straddle a solid tile
 * without either endpoint overlapping it and pass straight through. Dash and
 * movement-speed buffs make that reachable in normal play, so substepping is a
 * correctness requirement rather than a precaution — and because the substep
 * count is derived from the distance rather than from frame timing, the host and
 * a client with a different frame rate still take the same path.
 */
const MAX_SUBSTEP = PLAYER_RADIUS - 1;

/**
 * Advance a position by one input.
 *
 * Axes resolve SEPARATELY and in a fixed order (x then y). Separate resolution
 * gives wall-sliding, which is what makes a top-down game feel good rather than
 * sticky. Fixed order is what makes the result reproducible — resolving
 * whichever axis is larger first would be marginally smoother and would also
 * make the host and client disagree on diagonal approaches.
 */
export function stepMove(
  from: { x: number; y: number; facing: Dir },
  input: MoveInput,
  speed: number,
  solid: SolidAt,
): MoveResult {
  const dir = normalizeInput(input.dx, input.dy);
  const facing = facingFrom(input.dx, input.dy, from.facing);

  if (dir.x === 0 && dir.y === 0) {
    return { x: from.x, y: from.y, facing, blocked: false, travelled: 0 };
  }

  const dist = (speed * input.dtMs) / 1000;
  let x = from.x;
  let y = from.y;
  let blocked = false;

  const steps = Math.max(1, Math.ceil(dist / MAX_SUBSTEP));
  const step = dist / steps;

  for (let i = 0; i < steps; i++) {
    let movedThisStep = false;

    const nextX = clamp(x + dir.x * step, PLAYER_RADIUS, WORLD_PX - PLAYER_RADIUS);
    if (!collides(nextX, y, solid)) {
      if (nextX !== x) movedThisStep = true;
      x = nextX;
    } else {
      blocked = true;
    }

    const nextY = clamp(y + dir.y * step, PLAYER_RADIUS, WORLD_PX - PLAYER_RADIUS);
    if (!collides(x, nextY, solid)) {
      if (nextY !== y) movedThisStep = true;
      y = nextY;
    } else {
      blocked = true;
    }

    // Fully wedged: further substeps cannot help, and continuing would only
    // burn cycles on a player holding a direction into a corner.
    if (!movedThisStep) break;
  }

  return { x, y, facing, blocked, travelled: Math.hypot(x - from.x, y - from.y) };
}

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/**
 * Maximum distance the host will accept for one input.
 *
 * The host re-runs `stepMove` itself, so this is not the primary defence — it is
 * the sanity bound that catches a fabricated `dtMs`. Generous enough (2x) that
 * legitimate frame-time variance never trips it.
 */
export function maxTravelFor(speed: number, dtMs: number): number {
  return ((speed * dtMs) / 1000) * 2 + 1;
}

/** Clamp a client-reported delta time into a plausible frame. */
export const clampDt = (dtMs: number): number => (Number.isFinite(dtMs) ? clamp(dtMs, 0, 100) : 0);
