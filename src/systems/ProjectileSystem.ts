/**
 * Projectiles in flight: movement, collision, piercing and expiry.
 *
 * Handles: nothing. A projectile has no intent — it is the consequence of an
 *          `Attack` or an enemy's attack cadence, both already validated.
 * Emits:   ProjectileFired, ProjectileHit, plus whatever the shared combat
 *          resolver emits for a hit (EnemyDamaged/EnemyKilled/PlayerDamaged/...).
 * Mutates: world.projectiles, world.enemies, players.<id>.{health,...}
 *
 * ---------------------------------------------------------------------------
 * Who creates a projectile
 * ---------------------------------------------------------------------------
 * Not this system. `CombatSystem` (bows and projectile rods) and `EnemyAiSystem`
 * (archers, elementals, turrets) write a `ProjectileEntity` into world state, and
 * this system adopts anything it has not seen before — emitting `ProjectileFired`
 * at that moment. Systems therefore still never call each other: the state record
 * is the seam, exactly as it is for every other entity.
 *
 * ---------------------------------------------------------------------------
 * Pooling
 * ---------------------------------------------------------------------------
 * Projectiles are the highest-churn entity in the game: a cosmic bow fires three
 * arrows every 0.2s and each lives three seconds. What churns is not the state
 * record — that has to be a plain JSON object inside `world.projectiles`, and
 * recycling an object that a delta-compressor may still be comparing against is
 * how you get one arrow inheriting another's position — but the per-projectile
 * SIMULATION record: pierce budget, the set of things already hit, and the
 * scratch `WeaponLike` handed to `computeDamage`. Those are allocated once and
 * reused for the lifetime of the process, which is what `totalCreated` staying
 * flat while thousands of shots pass through demonstrates.
 *
 * ---------------------------------------------------------------------------
 * Host authority
 * ---------------------------------------------------------------------------
 * The whole update is host-only. Advancing projectiles on a client would be
 * harmless right up until the client's arrow reached an enemy a tick earlier than
 * the host's, at which point the two disagree about a kill. Clients interpolate
 * from synced positions.
 */

import type { CommandKind } from '../core/Commands';
import type { System, SystemCtx } from '../core/System';
import { TICK_MS } from '../core/System';
import type { Tick } from '../core/types';
import { SpatialHash } from '../core/SpatialHash';
import { ObjectPool } from '../core/ObjectPool';
import type { GameState } from '../state/GameState';
import { playerByNum } from '../state/GameState';
import type { EnemyEntity, ProjectileEntity } from '../state/WorldState';
import type { PlayerState } from '../state/PlayerState';
import { ENEMIES } from '../data/enemies';
import { TOOLS, isWeaponDef } from '../data/tools';
import type { Element } from '../data/schema/effects';
import { TILE_SIZE } from '../data/ids';
import { computeDamage } from './combat/damage';
import { effectiveStats } from './effects/aggregate';
import { PLAYER_RADIUS } from './movement/step';
import { createCombatResolver, OPEN_WORLD, toElement, type Collision } from './CombatSystem';

/** Projectiles are small; 3px reads as a point without being unhittable. */
const PROJECTILE_RADIUS = 3;

/**
 * Per-projectile simulation record. Pooled.
 *
 * `weapon` is a mutable object that structurally satisfies `WeaponLike`, so
 * `computeDamage` — the one damage formula, shared with melee — can be called
 * without allocating a definition per impact.
 */
interface ProjRuntime {
  id: string;
  /** Remaining extra targets after the first. -1 means the shot is spent. */
  pierceLeft: number;
  /** Entities already hit by this shot, so piercing cannot double-tap one target. */
  hit: string[];
  weapon: { damage: number; behavior: { element: Element } };
}

export interface ProjectileStats {
  /** Shots adopted (and therefore `ProjectileFired` events emitted). */
  fired: number;
  /** Impacts resolved. */
  hits: number;
  /** Shots removed for any reason. Should equal `fired` once the air is clear. */
  retired: number;
}

export type ProjectileSystemHandle = System & {
  readonly _stats: ProjectileStats;
  /** Exposed so a test can assert `totalCreated` stays far below shot count. */
  readonly _pool: ObjectPool<ProjRuntime>;
};

export function createProjectileSystem(ctx: SystemCtx, collision: Collision = OPEN_WORLD): ProjectileSystemHandle {
  const handles: readonly CommandKind[] = [];

  const resolver = createCombatResolver(ctx);
  const enemyHash = new SpatialHash<EnemyEntity>();
  const playerHash = new SpatialHash<PlayerState>();
  const indexedEnemies = new Set<string>();
  const indexedPlayers = new Set<string>();

  const pool = new ObjectPool<ProjRuntime>({
    create: () => ({ id: '', pierceLeft: 0, hit: [], weapon: { damage: 0, behavior: { element: 'physical' } } }),
    reset: (r) => {
      r.id = '';
      r.pierceLeft = 0;
      // Length reset, not a new array: the backing store is the point of pooling.
      r.hit.length = 0;
      r.weapon.damage = 0;
      r.weapon.behavior.element = 'physical';
    },
    initialSize: 32,
    maxSize: 512,
  });

  const live = new Map<string, ProjRuntime>();
  /** Sorted ids, reused. See the note in EnemyAiSystem: insertion order differs
   *  between peers and decides the order impacts (and therefore kills) resolve. */
  const sortedIds: string[] = [];
  /** Ids to remove after the walk; mutating the record mid-iteration is how you
   *  skip a projectile. */
  const retire: string[] = [];
  const _stats: ProjectileStats = { fired: 0, hits: 0, retired: 0 };

  function syncIndexes(s: GameState): void {
    for (const id of Object.keys(s.world.enemies)) {
      const e = s.world.enemies[id];
      if (e === undefined) continue;
      if (indexedEnemies.has(id)) enemyHash.move(id, e.x, e.y);
      else {
        enemyHash.insert(id, e.x, e.y, e);
        indexedEnemies.add(id);
      }
    }
    if (indexedEnemies.size !== Object.keys(s.world.enemies).length) {
      retire.length = 0;
      for (const id of indexedEnemies) {
        if (s.world.enemies[id] === undefined) retire.push(id);
      }
      for (const id of retire) {
        enemyHash.remove(id);
        indexedEnemies.delete(id);
      }
      retire.length = 0;
    }

    for (const id of Object.keys(s.players)) {
      const p = s.players[id];
      if (p === undefined) continue;
      if (!p.connected || p.health <= 0) {
        if (indexedPlayers.has(id)) {
          playerHash.remove(id);
          indexedPlayers.delete(id);
        }
        continue;
      }
      if (indexedPlayers.has(id)) playerHash.move(id, p.x, p.y);
      else {
        playerHash.insert(id, p.x, p.y, p);
        indexedPlayers.add(id);
      }
    }
  }

  function syncRoster(projectiles: Record<string, ProjectileEntity>): void {
    let n = 0;
    for (const key in projectiles) {
      if (projectiles[key] !== undefined) n++;
    }
    let stale = n !== sortedIds.length;
    if (!stale) {
      for (let i = 0; i < sortedIds.length; i++) {
        const id = sortedIds[i];
        if (id === undefined || projectiles[id] === undefined) {
          stale = true;
          break;
        }
      }
    }
    if (!stale) return;
    sortedIds.length = 0;
    for (const key in projectiles) {
      if (projectiles[key] !== undefined) sortedIds.push(key);
    }
    sortedIds.sort();
  }

  /**
   * Pierce budget for a shot, derived from the firing player's equipped weapon.
   *
   * `ProjectileEntity` is a frozen state shape with no pierce field, and adding
   * one is not this agent's to do. Re-deriving is sound: the weapon is looked up
   * on the tick the shot is adopted, which is the tick after it was fired, so the
   * only way to get it wrong is to swap weapons inside 50ms.
   */
  function pierceFor(s: GameState, p: ProjectileEntity): number {
    if (p.hostile) return 0;
    const owner = playerByNum(s, p.owner);
    const id = owner?.gear.weapon;
    if (id === undefined) return 0;
    const def = TOOLS[id as keyof typeof TOOLS];
    if (def === undefined || !isWeaponDef(def)) return 0;
    return def.behavior.pierce ?? 0;
  }

  function adopt(s: GameState, p: ProjectileEntity): ProjRuntime {
    const r = pool.acquire();
    r.id = p.id;
    r.pierceLeft = pierceFor(s, p);
    r.weapon.damage = p.damage;
    r.weapon.behavior.element = toElement(p.element);
    live.set(p.id, r);
    _stats.fired++;
    ctx.bus.emit({ e: 'ProjectileFired', projectile: p.id, at: { x: p.x, y: p.y } });
    return r;
  }

  function release(id: string): void {
    const r = live.get(id);
    if (r === undefined) return;
    live.delete(id);
    pool.release(r);
    _stats.retired++;
  }

  /** Impact accumulator, so the collision closure allocates nothing. */
  let current: ProjectileEntity | null = null;
  let currentRt: ProjRuntime | null = null;
  let spent = false;

  function impact(targetId: string, tx: number, ty: number, radius: number, apply: () => void): void {
    const p = current;
    const rt = currentRt;
    if (p === null || rt === null || spent) return;
    if (rt.hit.includes(targetId)) return;
    const dx = tx - p.x;
    const dy = ty - p.y;
    const reach = radius + PROJECTILE_RADIUS;
    if (dx * dx + dy * dy > reach * reach) return;

    rt.hit.push(targetId);
    _stats.hits++;
    apply();
    ctx.bus.emit({ e: 'ProjectileHit', projectile: p.id, at: { x: p.x, y: p.y } });
    if (rt.pierceLeft <= 0) spent = true;
    else rt.pierceLeft--;
  }

  function hitEnemy(enemy: EnemyEntity): void {
    const p = current;
    const rt = currentRt;
    if (p === null || rt === null) return;
    const def = ENEMIES[enemy.def];
    const radius = (Math.max(def.size[0] ?? 1, def.size[1] ?? 1) * TILE_SIZE) / 2;
    impact(enemy.id, enemy.x, enemy.y, radius, () => {
      const s = ctx.store.state;
      const owner = playerByNum(s, p.owner);
      if (owner === undefined) return;
      const stats = effectiveStats(s, owner.id, { enemy: def.id });
      const out = computeDamage(stats, rt.weapon, def, ctx.rng());
      resolver.hitEnemy({
        enemy,
        amount: out.amount,
        crit: out.crit,
        by: owner.id,
        // Null: a piercing shot and a multishot volley are supposed to stack, so
        // projectiles are not gated on the melee sweep's invulnerability frames.
        invulnKey: null,
        kx: p.vx,
        ky: p.vy,
        knockback: stats.knockback,
        lifesteal: stats.lifesteal,
      });
    });
  }

  function hitPlayer(target: PlayerState): void {
    const rt = currentRt;
    if (rt === null) return;
    impact(target.id, target.x, target.y, PLAYER_RADIUS, () => {
      resolver.hurtPlayer(target, rt.weapon.damage);
    });
  }

  return {
    name: 'ProjectileSystem',
    handles,
    _stats,
    _pool: pool,

    update(tick: Tick): void {
      if (!ctx.isHost()) return;
      const s = ctx.store.state;
      const projectiles = s.world.projectiles;

      syncIndexes(s);
      syncRoster(projectiles);

      // Runtimes whose entity vanished by another route (a wave cull, a load).
      if (live.size > sortedIds.length) {
        retire.length = 0;
        for (const id of live.keys()) {
          if (projectiles[id] === undefined) retire.push(id);
        }
        for (const id of retire) release(id);
        retire.length = 0;
      }

      retire.length = 0;
      const dt = TICK_MS / 1000;

      ctx.store.txn('projectiles:tick', () => {
        for (let i = 0; i < sortedIds.length; i++) {
          const id = sortedIds[i];
          if (id === undefined) continue;
          const p = projectiles[id];
          if (p === undefined) continue;

          const rt = live.get(id) ?? adopt(s, p);

          if (tick >= p.expiresAt) {
            retire.push(id);
            continue;
          }

          p.x += p.vx * dt;
          p.y += p.vy * dt;

          // A solid tile stops the shot at the tile it entered, which is what
          // makes cover meaningful and stops arrows crossing a cliff.
          if (collision.solidAt(Math.floor(p.x / TILE_SIZE), Math.floor(p.y / TILE_SIZE))) {
            ctx.bus.emit({ e: 'ProjectileHit', projectile: p.id, at: { x: p.x, y: p.y } });
            retire.push(id);
            continue;
          }

          current = p;
          currentRt = rt;
          spent = false;
          // Radius covers the largest plausible target half-extent plus the
          // projectile; the exact per-target test happens inside `impact`.
          const query = PROJECTILE_RADIUS + TILE_SIZE * 2;
          if (p.hostile) playerHash.forEachInCircle(p.x, p.y, query, hitPlayer);
          else enemyHash.forEachInCircle(p.x, p.y, query, hitEnemy);
          current = null;
          currentRt = null;

          if (spent) retire.push(id);
        }

        for (const id of retire) {
          delete projectiles[id];
          release(id);
        }
        retire.length = 0;
      });
    },

    destroy(): void {
      pool.releaseAll();
      live.clear();
      enemyHash.clear();
      playerHash.clear();
      indexedEnemies.clear();
      indexedPlayers.clear();
      sortedIds.length = 0;
    },
  };
}
