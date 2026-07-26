import { describe, expect, it } from 'vitest';
import {
  PLAYER_RADIUS,
  clampDt,
  facingFrom,
  maxTravelFor,
  normalizeInput,
  stepMove,
  type SolidAt,
} from './step';
import type { Dir } from '../../core/types';
import { LAND_GRID_SIZE, LAND_TILE_SPAN, TILE_SIZE } from '../../data/ids';

const open: SolidAt = () => false;
// `facing` is widened to Dir rather than the literal 'down', so a result can be
// fed straight back in when replaying a sequence of inputs.
const at = (x: number, y: number): { x: number; y: number; facing: Dir } => ({ x, y, facing: 'down' });
const WORLD_PX = LAND_GRID_SIZE * LAND_TILE_SPAN * TILE_SIZE;

describe('normalizeInput', () => {
  it('leaves sub-unit input alone so analogue sticks keep their magnitude', () => {
    expect(normalizeInput(0.5, 0)).toEqual({ x: 0.5, y: 0 });
  });

  it('normalizes diagonals so two keys are not faster than one', () => {
    const n = normalizeInput(1, 1);
    expect(Math.hypot(n.x, n.y)).toBeCloseTo(1, 10);
  });

  it('returns zero for zero input without dividing by zero', () => {
    expect(normalizeInput(0, 0)).toEqual({ x: 0, y: 0 });
  });
});

describe('facingFrom', () => {
  it('keeps the previous facing when input is idle', () => {
    expect(facingFrom(0, 0, 'left')).toBe('left');
  });

  it('maps the four cardinals', () => {
    expect(facingFrom(0, -1, 'down')).toBe('up');
    expect(facingFrom(0, 1, 'up')).toBe('down');
    expect(facingFrom(-1, 0, 'down')).toBe('left');
    expect(facingFrom(1, 0, 'down')).toBe('right');
  });

  it('breaks an exact diagonal toward vertical', () => {
    // Vertical wins because the sheets have distinct up/down art but mirror
    // left/right, so a wrong vertical guess is the more visible error.
    expect(facingFrom(1, 1, 'left')).toBe('down');
    expect(facingFrom(-1, -1, 'right')).toBe('up');
  });
});

describe('stepMove in open space', () => {
  it('travels speed * dt', () => {
    const r = stepMove(at(100, 100), { dx: 1, dy: 0, dtMs: 50 }, 96, open);
    expect(r.x).toBeCloseTo(100 + 96 * 0.05, 6);
    expect(r.y).toBe(100);
    expect(r.blocked).toBe(false);
  });

  it('covers the same distance diagonally as cardinally', () => {
    const a = stepMove(at(200, 200), { dx: 1, dy: 0, dtMs: 50 }, 96, open);
    const b = stepMove(at(200, 200), { dx: 1, dy: 1, dtMs: 50 }, 96, open);
    expect(b.travelled).toBeCloseTo(a.travelled, 6);
  });

  it('does not move on idle input', () => {
    const r = stepMove(at(100, 100), { dx: 0, dy: 0, dtMs: 50 }, 96, open);
    expect(r).toMatchObject({ x: 100, y: 100, travelled: 0, blocked: false });
  });

  it('is a pure function of its arguments', () => {
    // The property that makes prediction viable at all: identical inputs must
    // give identical output, on the client and on the host.
    const args = [at(37.5, 91.25), { dx: 0.7, dy: -0.3, dtMs: 33 }, 96, open] as const;
    expect(stepMove(...args)).toEqual(stepMove(...args));
  });
});

describe('stepMove collision', () => {
  // A vertical wall at tile x = 10.
  const wall: SolidAt = (tx) => tx === 10;

  it('stops before a wall and reports blocked', () => {
    const startX = 10 * TILE_SIZE - PLAYER_RADIUS - 1;
    const r = stepMove(at(startX, 100), { dx: 1, dy: 0, dtMs: 200 }, 500, wall);
    expect(r.blocked).toBe(true);
    expect(r.x).toBe(startX);
  });

  it('slides along a wall instead of sticking to it', () => {
    // Separate per-axis resolution is what produces sliding; without it, a
    // diagonal into a wall stops dead and the game feels sticky.
    const startX = 10 * TILE_SIZE - PLAYER_RADIUS - 1;
    const r = stepMove(at(startX, 100), { dx: 1, dy: 1, dtMs: 100 }, 200, wall);
    expect(r.x).toBe(startX);
    expect(r.y).toBeGreaterThan(100);
    expect(r.blocked).toBe(true);
  });

  it('resolves axes in a fixed order so host and client cannot disagree', () => {
    // Resolving the larger axis first would be marginally smoother and would
    // also make two implementations diverge on diagonal approaches.
    const corner: SolidAt = (tx, ty) => tx === 10 && ty === 10;
    const a = stepMove({ x: 10 * TILE_SIZE - 9, y: 10 * TILE_SIZE - 9, facing: 'down' }, { dx: 0.9, dy: 0.4, dtMs: 50 }, 300, corner);
    const b = stepMove({ x: 10 * TILE_SIZE - 9, y: 10 * TILE_SIZE - 9, facing: 'down' }, { dx: 0.9, dy: 0.4, dtMs: 50 }, 300, corner);
    expect(a).toEqual(b);
  });

  it('never tunnels through a wall at high speed', () => {
    let x = 10 * TILE_SIZE - 40;
    for (let i = 0; i < 60; i++) {
      const r = stepMove({ x, y: 100, facing: 'right' }, { dx: 1, dy: 0, dtMs: 100 }, 4000, wall);
      x = r.x;
    }
    expect(x).toBeLessThan(10 * TILE_SIZE);
  });

  it('keeps the player inside the world bounds', () => {
    const far = stepMove(at(WORLD_PX - 10, WORLD_PX - 10), { dx: 1, dy: 1, dtMs: 1000 }, 5000, open);
    expect(far.x).toBeLessThanOrEqual(WORLD_PX - PLAYER_RADIUS);
    expect(far.y).toBeLessThanOrEqual(WORLD_PX - PLAYER_RADIUS);

    const near = stepMove(at(2, 2), { dx: -1, dy: -1, dtMs: 1000 }, 5000, open);
    expect(near.x).toBeGreaterThanOrEqual(PLAYER_RADIUS);
    expect(near.y).toBeGreaterThanOrEqual(PLAYER_RADIUS);
  });
});

describe('prediction convergence', () => {
  it('reaches the same position whether stepped once or many times', () => {
    // Not exactly equal — accumulating 10 steps of 5ms is not identical float
    // arithmetic to one 50ms step — but it must stay within a pixel, which is
    // the reconciliation tolerance the network layer relies on.
    const one = stepMove(at(50, 50), { dx: 1, dy: 0.5, dtMs: 50 }, 96, open);
    let cur = at(50, 50);
    for (let i = 0; i < 10; i++) {
      const r = stepMove(cur, { dx: 1, dy: 0.5, dtMs: 5 }, 96, open);
      cur = { x: r.x, y: r.y, facing: r.facing };
    }
    expect(Math.hypot(cur.x - one.x, cur.y - one.y)).toBeLessThan(1);
  });

  it('converges over 300 sequential inputs, matching the reconciliation test', () => {
    const replay = (): { x: number; y: number } => {
      let cur = at(100, 100);
      for (let i = 0; i < 300; i++) {
        const r = stepMove(cur, { dx: Math.sin(i) , dy: Math.cos(i), dtMs: 50 }, 96, open);
        cur = { x: r.x, y: r.y, facing: r.facing };
      }
      return cur;
    };
    const a = replay();
    const b = replay();
    expect(a).toEqual(b);
  });
});

describe('anti-cheat bounds', () => {
  it('maxTravelFor allows legitimate frame variance but bounds a forged dt', () => {
    expect(maxTravelFor(96, 50)).toBeGreaterThan((96 * 50) / 1000);
    expect(maxTravelFor(96, 50)).toBeLessThan((96 * 1000) / 1000);
  });

  it('clampDt rejects nonsense without throwing', () => {
    expect(clampDt(50)).toBe(50);
    expect(clampDt(99999)).toBe(100);
    expect(clampDt(-5)).toBe(0);
    expect(clampDt(Number.NaN)).toBe(0);
    expect(clampDt(Number.POSITIVE_INFINITY)).toBe(0);
  });
});
