/**
 * EnemyAiSystem tests, in two halves.
 *
 * The first half drives `behaviors.decide` directly — it is pure, so every
 * archetype can be pinned with object literals and no world at all. The second
 * half runs the system against a real harness for the things that need one:
 * collision, projectiles, spawning, and the two properties that would otherwise
 * only show up as a multiplayer desync (deterministic tie-breaks, and a hot path
 * that does not allocate).
 */

import { describe, expect, it, vi } from 'vitest';
import { SimHarness } from '../test/fixtures/SimHarness';
import { createEnemyAiSystem, type EnemyAiSystemHandle } from './EnemyAiSystem';
import { decide, newDecision, firesProjectiles, type AiInput, type AiState } from './ai/behaviors';
import { SpatialHash } from '../core/SpatialHash';
import type { SystemCtx } from '../core/System';
import type { EnemyEntity } from '../state/WorldState';
import type { EntityId, PlayerId } from '../core/types';
import { asEntityId, asLandIndex, asPlayerId, asTick } from '../core/types';
import { ENEMIES } from '../data/enemies';
import type { EnemyId } from '../data/ids';
import { TILE_SIZE } from '../data/ids';
import { BALANCE } from '../data/balance';
import { landCenter } from '../state/createState';
import { _clearEnemyStatsCache } from './combat/damage';
import type { Collision } from './CombatSystem';

const CENTRE = landCenter(24);
const P1 = asPlayerId('p1');
const P2 = asPlayerId('p2');
const TARGET_ID = asEntityId('p1:target');

// ---------------------------------------------------------------------------
// Pure state machine
// ---------------------------------------------------------------------------

function ai(def: EnemyId, over: Partial<AiInput> = {}): AiInput {
  const profile = ENEMIES[def].ai;
  return {
    profile,
    state: 'idle',
    x: 0,
    y: 0,
    spawnX: 0,
    spawnY: 0,
    hpFrac: 1,
    target: null,
    tick: 100,
    nextAttackAt: 0,
    attackRangePx: profile.attackRange * TILE_SIZE,
    wanderAngle: 0,
    ...over,
  };
}

function run(input: AiInput): { move: { x: number; y: number }; attack: EntityId | null; nextState: AiState } {
  const out = newDecision();
  decide(input, out);
  return { move: { x: out.move.x, y: out.move.y }, attack: out.attack, nextState: out.nextState };
}

const at = (x: number, y: number): { id: EntityId; x: number; y: number } => ({ id: TARGET_ID, x, y });

describe('behaviors — archetypes', () => {
  it('melee chases a player inside aggro range', () => {
    const d = run(ai('larva', { target: at(60, 0) }));
    expect(d.nextState).toBe('chase');
    expect(d.move.x).toBeCloseTo(1);
  });

  it('melee stops moving once inside attack range', () => {
    const d = run(ai('larva', { target: at(10, 0), state: 'chase' }));
    expect(d.nextState).toBe('attack');
    expect(d.move.x).toBe(0);
    expect(d.attack).toBe(TARGET_ID);
  });

  it('charger keeps closing while it attacks', () => {
    const d = run(ai('wild_boar', { target: at(20, 0), state: 'chase' }));
    expect(d.nextState).toBe('attack');
    expect(d.move.x).toBeCloseTo(1);
  });

  it('ranged kites when the player closes inside half its reach', () => {
    const d = run(ai('skeleton_archer', { target: at(50, 0), state: 'attack' }));
    expect(d.nextState).toBe('attack');
    expect(d.move.x).toBeCloseTo(-1);
  });

  it('ranged holds position at a comfortable distance', () => {
    const d = run(ai('skeleton_archer', { target: at(120, 0), state: 'attack' }));
    expect(d.nextState).toBe('attack');
    expect(d.move.x).toBe(0);
  });

  it('stationary never moves, even with a player in aggro range', () => {
    const chase = run(ai('watcher', { target: at(200, 0) }));
    expect(chase.move).toEqual({ x: 0, y: 0 });
    expect(chase.nextState).toBe('idle');
    const shoot = run(ai('watcher', { target: at(100, 0) }));
    expect(shoot.move).toEqual({ x: 0, y: 0 });
    expect(shoot.nextState).toBe('attack');
    expect(shoot.attack).toBe(TARGET_ID);
  });

  it('flyer chases like a melee enemy (its difference is collision, not intent)', () => {
    const d = run(ai('ice_bat', { target: at(100, 0) }));
    expect(d.nextState).toBe('chase');
    expect(d.move.x).toBeCloseTo(1);
  });

  it('summoner chases and attacks in melee when it has no projectile', () => {
    expect(firesProjectiles(ENEMIES.slime_king.ai)).toBe(false);
    const d = run(ai('slime_king', { target: at(20, 0) }));
    expect(d.nextState).toBe('attack');
    expect(d.attack).toBe(TARGET_ID);
  });

  it('summoner with a projectile is treated as ranged', () => {
    expect(firesProjectiles(ENEMIES.void_sovereign.ai)).toBe(true);
  });

  it('flees below fleeBelow, running away from the target', () => {
    const d = run(ai('larva', { target: at(30, 0), hpFrac: 0.1, state: 'chase' }));
    expect(d.nextState).toBe('flee');
    expect(d.move.x).toBeCloseTo(-1);
  });

  it('does not flee when fleeBelow is 0', () => {
    const d = run(ai('slime', { target: at(30, 0), hpFrac: 0.01 }));
    expect(d.nextState).not.toBe('flee');
  });

  it('returns home when dragged past the leash, ignoring the player', () => {
    const leash = ENEMIES.larva.ai.leashRange * TILE_SIZE;
    const d = run(ai('larva', { x: leash + 40, y: 0, target: at(leash + 50, 0), state: 'chase' }));
    expect(d.nextState).toBe('wander');
    expect(d.move.x).toBeCloseTo(-1);
  });

  it('respects attack cadence: no attack before nextAttackAt', () => {
    const early = run(ai('larva', { target: at(10, 0), tick: 10, nextAttackAt: 40 }));
    expect(early.nextState).toBe('attack');
    expect(early.attack).toBeNull();
    const ready = run(ai('larva', { target: at(10, 0), tick: 40, nextAttackAt: 40 }));
    expect(ready.attack).toBe(TARGET_ID);
  });

  it('a stunned enemy spends one tick doing nothing and then re-evaluates', () => {
    const d = run(ai('larva', { target: at(10, 0), state: 'stunned' }));
    expect(d.nextState).toBe('idle');
    expect(d.move).toEqual({ x: 0, y: 0 });
    expect(d.attack).toBeNull();
  });

  it('wanders when no player is in range', () => {
    const d = run(ai('larva', { wanderAngle: 0 }));
    expect(d.nextState).toBe('wander');
    expect(Math.hypot(d.move.x, d.move.y)).toBeGreaterThan(0);
    expect(Math.hypot(d.move.x, d.move.y)).toBeLessThan(1);
  });

  it('a wander heading is a pure function of the angle', () => {
    const a = run(ai('larva', { wanderAngle: 1.234 }));
    const b = run(ai('larva', { wanderAngle: 1.234 }));
    expect(a.move).toEqual(b.move);
  });

  it('never produces NaN when standing exactly on its target', () => {
    const d = run(ai('larva', { target: at(0, 0) }));
    expect(Number.isFinite(d.move.x)).toBe(true);
    expect(Number.isFinite(d.move.y)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// System harness
// ---------------------------------------------------------------------------

const WALL_TX = 40;
const WALL: Collision = { solidAt: (tx) => tx === WALL_TX };

interface Rig {
  h: SimHarness;
  sys: EnemyAiSystemHandle;
}

let counter = 0;

function rig(opts: { players?: number; isHost?: boolean; seed?: number; collision?: Collision } = {}): Rig {
  _clearEnemyStatsCache();
  let sys: EnemyAiSystemHandle | null = null;
  const h = new SimHarness({
    seed: opts.seed ?? 777,
    players: opts.players ?? 1,
    isHost: opts.isHost ?? true,
    systems: [
      (ctx: SystemCtx) => {
        sys = createEnemyAiSystem(ctx, opts.collision);
        return sys;
      },
    ],
  });
  h.store.txn('test:setup', (s) => {
    for (const p of Object.values(s.players)) {
      p.x = CENTRE.x;
      p.y = CENTRE.y;
    }
    // Nothing owned by default, so the respawn top-up cannot confound a test
    // that is about behaviour.
    for (const land of s.world.lands) land.owned = false;
  });
  if (sys === null) throw new Error('system not constructed');
  return { h, sys };
}

function addEnemy(h: SimHarness, def: EnemyId, x: number, y: number, over: Partial<EnemyEntity> = {}): EnemyEntity {
  const id = asEntityId(`test:a${++counter}`);
  const e: EnemyEntity = {
    id,
    def,
    x,
    y,
    vx: 0,
    vy: 0,
    hp: ENEMIES[def].hp,
    land: asLandIndex(24),
    ai: 'idle',
    target: null,
    nextAttackAt: asTick(0),
    phase: 0,
    fromWave: 0,
    ...over,
  };
  h.store.txn('test:addEnemy', (s) => {
    s.world.enemies[id] = e;
  });
  return e;
}

describe('EnemyAiSystem — engagement', () => {
  it('aggroes when a player walks into range and drops back when they leave', () => {
    const { h } = rig();
    const e = addEnemy(h, 'larva', CENTRE.x + 400, CENTRE.y);
    h.tick(2);
    expect(e.ai).toBe('idle');

    h.store.txn('test:approach', (s) => {
      const p = s.players[P1];
      if (p !== undefined) p.x = CENTRE.x + 400 - 40;
    });
    h.tick(1);
    expect(e.ai).toBe('chase');
    expect(e.target).toBe(P1);

    h.store.txn('test:retreat', (s) => {
      const p = s.players[P1];
      if (p !== undefined) p.x = CENTRE.x;
    });
    h.tick(1);
    expect(e.target).toBeNull();
  });

  it('returns toward its spawn after being dragged past the leash', () => {
    const { h } = rig();
    const e = addEnemy(h, 'larva', CENTRE.x, CENTRE.y);
    h.tick(1); // records the spawn anchor
    const leash = ENEMIES.larva.ai.leashRange * TILE_SIZE;
    h.store.txn('test:drag', (s) => {
      e.x = CENTRE.x + leash + 60;
      const p = s.players[P1];
      if (p !== undefined) p.x = CENTRE.x + leash + 80;
    });
    const before = e.x;
    h.tick(20);
    expect(e.x).toBeLessThan(before);
    expect(e.ai).toBe('wander');
  });

  it('a melee enemy damages the player on contact', () => {
    const { h } = rig();
    addEnemy(h, 'larva', CENTRE.x + 10, CENTRE.y);
    h.tick(1);
    expect(h.emitted('PlayerDamaged')).toHaveLength(1);
    expect(h.last('PlayerDamaged')?.amount).toBe(ENEMIES.larva.damage);
  });

  it('player i-frames stop three enemies emptying a health bar in one tick', () => {
    const { h } = rig();
    addEnemy(h, 'larva', CENTRE.x + 10, CENTRE.y);
    addEnemy(h, 'larva', CENTRE.x - 10, CENTRE.y);
    addEnemy(h, 'larva', CENTRE.x, CENTRE.y + 10);
    h.tick(1);
    expect(h.emitted('PlayerDamaged')).toHaveLength(1);
  });

  it('honours the attack cadence rather than hitting every tick', () => {
    const { h } = rig();
    addEnemy(h, 'larva', CENTRE.x + 10, CENTRE.y);
    // Long enough for exactly two cadence windows; i-frames are shorter than the
    // larva's 42-tick period, so cadence is the binding constraint.
    h.tick(ENEMIES.larva.ai.attackPeriodTicks + 2);
    expect(h.emitted('PlayerDamaged')).toHaveLength(2);
  });

  it('a ranged enemy fires a projectile instead of touching the player', () => {
    const { h } = rig();
    addEnemy(h, 'skeleton_archer', CENTRE.x + 100, CENTRE.y);
    h.tick(1);
    expect(Object.keys(h.state.world.projectiles)).toHaveLength(1);
    expect(h.emitted('PlayerDamaged')).toHaveLength(0);
    const shot = Object.values(h.state.world.projectiles)[0];
    expect(shot?.hostile).toBe(true);
    expect(shot?.vx).toBeLessThan(0);
  });

  it('a boss phase that adds projectileCount fires more of them', () => {
    const { h } = rig();
    addEnemy(h, 'thunder_elemental', CENTRE.x + 100, CENTRE.y, { phase: 1 });
    h.tick(1);
    // phase 1 adds +2 to the base 1.
    expect(Object.keys(h.state.world.projectiles)).toHaveLength(3);
  });

  it('ignores a dead player as a target', () => {
    const { h } = rig();
    h.store.txn('test:kill', (s) => {
      const p = s.players[P1];
      if (p !== undefined) p.health = 0;
    });
    const e = addEnemy(h, 'larva', CENTRE.x + 10, CENTRE.y);
    h.tick(2);
    expect(e.target).toBeNull();
    expect(h.emitted('PlayerDamaged')).toHaveLength(0);
  });

  it('runs no AI at all on a client', () => {
    const { h } = rig({ isHost: false });
    const e = addEnemy(h, 'larva', CENTRE.x + 10, CENTRE.y);
    h.tick(20);
    expect(e.x).toBe(CENTRE.x + 10);
    expect(h.emitted('PlayerDamaged')).toHaveLength(0);
  });
});

describe('EnemyAiSystem — movement and collision', () => {
  it('a walking enemy is stopped by the same solid tiles that stop a player', () => {
    const { h } = rig({ collision: WALL });
    // West of the wall column, with the player east of it.
    const e = addEnemy(h, 'larva', WALL_TX * TILE_SIZE - 32, CENTRE.y);
    h.store.txn('test:place', (s) => {
      const p = s.players[P1];
      if (p !== undefined) {
        p.x = WALL_TX * TILE_SIZE + 40;
        p.y = CENTRE.y;
      }
    });
    h.tick(120);
    expect(e.x).toBeLessThan(WALL_TX * TILE_SIZE);
  });

  it('a flyer crosses the same wall', () => {
    const { h } = rig({ collision: WALL });
    const e = addEnemy(h, 'ice_bat', WALL_TX * TILE_SIZE - 32, CENTRE.y);
    h.store.txn('test:place', (s) => {
      const p = s.players[P1];
      if (p !== undefined) {
        p.x = WALL_TX * TILE_SIZE + 40;
        p.y = CENTRE.y;
      }
    });
    h.tick(60);
    expect(e.x).toBeGreaterThan((WALL_TX + 1) * TILE_SIZE);
  });

  it('integrates and decays knockback velocity', () => {
    const { h } = rig();
    const e = addEnemy(h, 'larva', CENTRE.x + 400, CENTRE.y, { vx: 200, vy: 0, ai: 'stunned' });
    h.tick(1);
    expect(e.x).toBeGreaterThan(CENTRE.x + 400);
    expect(e.vx).toBeLessThan(200);
    h.tick(20);
    expect(e.vx).toBe(0);
  });

  it('a stationary enemy never moves', () => {
    const { h } = rig();
    const e = addEnemy(h, 'watcher', CENTRE.x + 100, CENTRE.y);
    h.tick(50);
    expect(e.x).toBe(CENTRE.x + 100);
    expect(e.y).toBe(CENTRE.y);
  });
});

describe('EnemyAiSystem — target selection', () => {
  it('picks the nearer player', () => {
    const { h } = rig({ players: 2 });
    h.store.txn('test:spread', (s) => {
      const a = s.players[P1];
      const b = s.players[P2];
      if (a !== undefined) a.x = CENTRE.x - 70;
      if (b !== undefined) b.x = CENTRE.x - 20;
    });
    const e = addEnemy(h, 'larva', CENTRE.x, CENTRE.y);
    h.tick(1);
    expect(e.target).toBe(P2);
  });

  it('breaks an exact tie by the LOWER seat, over repeated runs', () => {
    for (let i = 0; i < 25; i++) {
      const { h } = rig({ players: 2, seed: 1000 + i });
      h.store.txn('test:mirror', (s) => {
        const a = s.players[P1];
        const b = s.players[P2];
        if (a !== undefined) a.x = CENTRE.x - 50;
        if (b !== undefined) b.x = CENTRE.x + 50;
      });
      const e = addEnemy(h, 'larva', CENTRE.x, CENTRE.y);
      h.tick(1);
      expect(e.target).toBe(P1);
      h.destroy();
    }
  });

  it('breaks the tie by seat even when the record is ordered the other way', () => {
    const { h } = rig({ players: 2 });
    h.store.txn('test:reorder', (s) => {
      const a = s.players[P1] as NonNullable<(typeof s.players)[PlayerId]>;
      const b = s.players[P2] as NonNullable<(typeof s.players)[PlayerId]>;
      a.x = CENTRE.x - 50;
      b.x = CENTRE.x + 50;
      // Rebuild the record with p2 first, which is exactly what a reconnect can
      // do and exactly the thing an insertion-order tie-break would break on.
      delete s.players[P1];
      delete s.players[P2];
      s.players[P2] = b;
      s.players[P1] = a;
    });
    const e = addEnemy(h, 'larva', CENTRE.x, CENTRE.y);
    h.tick(1);
    expect(e.target).toBe(P1);
  });
});

describe('EnemyAiSystem — respawn top-up', () => {
  const PERIOD = BALANCE.world.enemySpawnPeriodTicks;

  function own(h: SimHarness, land: number): void {
    h.store.txn('test:own', (s) => {
      const l = s.world.lands[land];
      if (l !== undefined) l.owned = true;
    });
  }

  function setNight(h: SimHarness, night: boolean): void {
    h.store.txn('test:clock', (s) => {
      s.world.timeOfDay = night ? 0.9 : 0.3;
    });
  }

  function countOn(h: SimHarness, land: number): number {
    return Object.values(h.state.world.enemies).filter((e) => e.land === land).length;
  }

  it('tops an owned land up toward enemiesPerLand', () => {
    const { h } = rig();
    own(h, 24);
    h.tick(PERIOD + 1);
    const n = countOn(h, 24);
    expect(n).toBeGreaterThanOrEqual(BALANCE.world.enemiesPerLand[0]);
    expect(n).toBeLessThanOrEqual(BALANCE.world.enemiesPerLand[1]);
  });

  it('never spawns on unowned land', () => {
    const { h } = rig();
    h.tick(PERIOD * 3 + 1);
    expect(Object.keys(h.state.world.enemies)).toHaveLength(0);
  });

  it('never exceeds maxEnemiesPerLand however long it runs', () => {
    const { h } = rig();
    own(h, 24);
    for (let i = 0; i < 6; i++) {
      h.tick(PERIOD);
      expect(countOn(h, 24)).toBeLessThanOrEqual(BALANCE.world.maxEnemiesPerLand);
    }
  });

  it('adds nothing to a land already at the cap', () => {
    const { h } = rig();
    own(h, 24);
    for (let i = 0; i < BALANCE.world.maxEnemiesPerLand; i++) {
      addEnemy(h, 'slime', CENTRE.x + i, CENTRE.y);
    }
    h.tick(PERIOD + 1);
    expect(countOn(h, 24)).toBe(BALANCE.world.maxEnemiesPerLand);
  });

  it('spawns nocturnal-only biomes at night and not during the day', () => {
    // Land 21 is graveyard, and every graveyard enemy is nocturnal.
    const day = rig();
    own(day.h, 21);
    setNight(day.h, false);
    day.h.tick(PERIOD + 1);
    expect(Object.keys(day.h.state.world.enemies)).toHaveLength(0);

    const night = rig();
    own(night.h, 21);
    setNight(night.h, true);
    night.h.tick(PERIOD + 1);
    const spawned = Object.values(night.h.state.world.enemies);
    expect(spawned.length).toBeGreaterThan(0);
    for (const e of spawned) expect(ENEMIES[e.def].nocturnal).toBe(true);
  });

  it('only spawns enemies whose biomes include the land', () => {
    const { h } = rig();
    own(h, 24); // grass
    h.tick(PERIOD + 1);
    for (const e of Object.values(h.state.world.enemies)) {
      expect(ENEMIES[e.def].biomes).toContain('grass');
      expect(ENEMIES[e.def].isBoss).not.toBe(true);
    }
  });
});

describe('EnemyAiSystem — determinism and cost', () => {
  function longRun(seed: number): string {
    const { h } = rig({ seed });
    h.store.txn('test:own', (s) => {
      const l = s.world.lands[24];
      if (l !== undefined) l.owned = true;
    });
    for (let i = 0; i < 6; i++) addEnemy(h, 'slime', CENTRE.x + 30 + i * 9, CENTRE.y + 12);
    addEnemy(h, 'skeleton_archer', CENTRE.x + 90, CENTRE.y);
    addEnemy(h, 'watcher', CENTRE.x - 90, CENTRE.y);
    h.tick(500);
    const out = JSON.stringify({ enemies: h.state.world.enemies, players: h.state.players });
    h.destroy();
    return out;
  }

  it('is bit-identical across two runs on the same seed', () => {
    counter = 0;
    const a = longRun(31);
    counter = 0;
    const b = longRun(31);
    expect(a).toBe(b);
  });

  it('leaves no NaN in state after 500 ticks', () => {
    const { h } = rig();
    for (let i = 0; i < 6; i++) addEnemy(h, 'slime', CENTRE.x + 20 + i * 7, CENTRE.y);
    h.tick(500);
    h.assertNoNaN();
  });

  it('skips idle enemies with no player anywhere near', () => {
    const { h, sys } = rig();
    for (let i = 0; i < 8; i++) addEnemy(h, 'larva', CENTRE.x + 900 + i * 20, CENTRE.y + 900);
    h.tick(100);
    expect(sys._stats.skipped).toBe(800);
    expect(sys._stats.evaluated).toBe(0);
  });

  it('8 enemies x 500 ticks allocates nothing in the hot path', () => {
    const queryCircle = vi.spyOn(SpatialHash.prototype, 'queryCircle');
    const queryRect = vi.spyOn(SpatialHash.prototype, 'queryRect');
    try {
      const { h, sys } = rig();
      h.store.txn('test:tank', (s) => {
        const p = s.players[P1];
        if (p !== undefined) p.health = 1e6;
      });
      for (let i = 0; i < 8; i++) addEnemy(h, 'slime', CENTRE.x + 40 + i * 5, CENTRE.y + 10);
      h.tick(500);

      // Every enemy evaluated every tick, and the sorted roster built exactly
      // once — so the per-tick path allocated no array, no key list and no sort.
      expect(sys._stats.evaluated).toBe(8 * 500);
      expect(sys._stats.rebuilds).toBe(1);
      // The allocating query paths were never taken: everything went through
      // `forEachInCircle` and `queryNearest`, which lend a shared buffer.
      expect(queryCircle).toHaveBeenCalledTimes(0);
      expect(queryRect).toHaveBeenCalledTimes(0);
    } finally {
      queryCircle.mockRestore();
      queryRect.mockRestore();
    }
  });

  it('rebuilds the sorted roster when the enemy set changes, and only then', () => {
    const { h, sys } = rig();
    addEnemy(h, 'slime', CENTRE.x + 40, CENTRE.y);
    h.tick(10);
    expect(sys._stats.rebuilds).toBe(1);
    addEnemy(h, 'slime', CENTRE.x + 45, CENTRE.y);
    h.tick(10);
    expect(sys._stats.rebuilds).toBe(2);
    h.tick(30);
    expect(sys._stats.rebuilds).toBe(2);
  });

  it('handles no commands at all', () => {
    const { sys } = rig();
    expect(sys.handles).toHaveLength(0);
  });
});
