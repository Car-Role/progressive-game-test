/**
 * Enemy behaviour, enemy movement, enemy attacks and enemy respawn.
 *
 * Handles: nothing. Enemies have no intents to validate — every decision here is
 *          the host's, so there is no command a client could send.
 * Emits:   PlayerDamaged, PlayerDied (through the shared combat resolver).
 * Mutates: world.enemies, world.projectiles, world.entityCounters,
 *          players.<id>.{health,cooldowns,stats}
 *
 * ---------------------------------------------------------------------------
 * Host authority
 * ---------------------------------------------------------------------------
 * The entire update is gated on `isHost`. A client that ran AI locally would
 * pick its own targets, roll its own wander headings and move enemies to its own
 * positions, and would then be corrected on every sync — which reads as enemies
 * teleporting. Clients render enemies from synced state and nothing else.
 *
 * ---------------------------------------------------------------------------
 * Performance
 * ---------------------------------------------------------------------------
 * This is the one system that runs per enemy per tick, and the O(n^2) all-pairs
 * target scan is the documented performance failure of the game this project is
 * modelled on. So:
 *
 *  - Target search goes through `SpatialHash`, never a scan of `world.players`.
 *  - `queryNearest` answers "is anyone near at all" with an expanding-ring bail,
 *    so the common case (a parcel with no player on it) costs one cell lookup.
 *  - An idle enemy with nobody nearby is skipped entirely.
 *  - Nothing in the hot path allocates: the decision buffer, the AI input, the
 *    target scratch and the sorted-id array are all reused, and the sorted array
 *    is rebuilt only when the enemy set actually changes.
 *  - The AI consumes NO randomness. Wander headings come from a hash of
 *    (enemy id, wander phase), so adding an enemy cannot shift the shared RNG
 *    stream and silently rewrite every later loot roll in the world.
 */

import type { CommandKind } from '../core/Commands';
import type { System, SystemCtx } from '../core/System';
import { TICK_MS } from '../core/System';
import type { EntityId, LandIndex, PlayerNum, Tick } from '../core/types';
import { asLandIndex, asPlayerNum, asTick } from '../core/types';
import { hashString } from '../core/Rng';
import { SpatialHash } from '../core/SpatialHash';
import type { GameState } from '../state/GameState';
import type { EnemyEntity } from '../state/WorldState';
import type { PlayerState } from '../state/PlayerState';
import { isNight } from '../state/selectors/world';
import { BALANCE } from '../data/balance';
import { ENEMIES } from '../data/enemies';
import type { EnemyDef } from '../data/schema/world';
import {
  ENEMY_IDS,
  LAND_COUNT,
  LAND_GRID_SIZE,
  LAND_TILE_SPAN,
  TILE_SIZE,
  type EnemyId,
} from '../data/ids';
import { enemyStats } from './combat/damage';
import { stepMove, type SolidAt } from './movement/step';
import { decide, newDecision, firesProjectiles, WANDER_PERIOD_TICKS, type AiInput, type AiState, type AiTarget } from './ai/behaviors';
import { createCombatResolver, mintEntityId, OPEN_WORLD, type Collision } from './CombatSystem';

/** Extra reach on the "is a player near at all" bail-out test, so an enemy does
 *  not flicker between skipped and active on the aggro boundary. */
const BAIL_MARGIN_PX = TILE_SIZE * 2;

/** Per-tick multiplier on knockback velocity. 0.72 lands a 140px/s shove in
 *  about half a second, which is long enough to read and short enough that the
 *  enemy is not out of the fight. */
const KNOCKBACK_DECAY = 0.72;
/** Below this the shove is over; snapping to zero avoids a permanent dribble. */
const KNOCKBACK_FLOOR = 4;

/** Flyers cross water and cliffs. Sharing one closure keeps it allocation-free. */
const NO_SOLID: SolidAt = () => false;

/** Hostile projectiles have no owning seat. Seat 0 exists for exactly this. */
const NO_SEAT: PlayerNum = asPlayerNum(0);

const LAND_SPAN_PX = LAND_TILE_SPAN * TILE_SIZE;

/** Counters a test can assert on instead of timing anything, which is what makes
 *  the performance test deterministic rather than flaky. */
export interface AiStats {
  /** Enemies whose behaviour was evaluated in full. */
  evaluated: number;
  /** Enemies skipped by the idle/far bail-out. */
  skipped: number;
  /** Times the sorted-id array was rebuilt. Should be 1 for a static roster. */
  rebuilds: number;
  /** Respawn top-up passes performed. */
  spawnPasses: number;
}

export type EnemyAiSystemHandle = System & { readonly _stats: AiStats };

export function createEnemyAiSystem(ctx: SystemCtx, collision: Collision = OPEN_WORLD): EnemyAiSystemHandle {
  const handles: readonly CommandKind[] = [];

  const resolver = createCombatResolver(ctx);
  const playerHash = new SpatialHash<PlayerState>();
  const indexedPlayers = new Set<string>();

  /**
   * Enemy ids in sorted order.
   *
   * `Object.values` is insertion order, and two peers can insert differently
   * after a host migration or a reconnect. Iteration order decides the order
   * entity ids are minted for projectiles and summons, so an insertion-order
   * walk is a silent desync. Sorted once per roster change, reused every tick.
   */
  const sortedIds: string[] = [];

  const decision = newDecision();
  const scratchTarget: AiTarget = { id: '' as EntityId, x: 0, y: 0 };
  const input: AiInput = {
    profile: ENEMIES.larva.ai,
    state: 'idle',
    x: 0,
    y: 0,
    spawnX: 0,
    spawnY: 0,
    hpFrac: 1,
    target: null,
    tick: 0,
    nextAttackAt: 0,
    attackRangePx: 0,
    wanderAngle: 0,
  };

  /** Cached numeric hash per enemy id, for wander headings. */
  const idHash = new Map<string, number>();
  /** Spawn anchor per enemy, for leashing. Derived from where the enemy first
   *  appeared rather than stored in state, which would be one more field to
   *  serialize and migrate for something reconstructible. */
  const spawnAt = new Map<string, { x: number; y: number }>();
  /** Reused across respawn passes. */
  const perLand = new Int32Array(LAND_COUNT);

  const _stats: AiStats = { evaluated: 0, skipped: 0, rebuilds: 0, spawnPasses: 0 };

  // -------------------------------------------------------------------------
  // Bookkeeping
  // -------------------------------------------------------------------------

  function syncPlayers(s: GameState): void {
    for (const id of Object.keys(s.players)) {
      const p = s.players[id];
      if (p === undefined) continue;
      // Dead and disconnected players are not targets, and leaving them indexed
      // would have enemies crowd a corpse.
      if (!p.connected || p.health <= 0) {
        if (indexedPlayers.has(id)) {
          playerHash.remove(id);
          indexedPlayers.delete(id);
        }
        continue;
      }
      if (indexedPlayers.has(id)) {
        playerHash.move(id, p.x, p.y);
      } else {
        playerHash.insert(id, p.x, p.y, p);
        indexedPlayers.add(id);
      }
    }
  }

  /**
   * Keep `sortedIds` in step with state without allocating on a quiet tick.
   *
   * `for...in` rather than `Object.keys`, because the latter materialises an
   * array 20 times a second for a check that almost always passes.
   */
  function syncRoster(enemies: Record<string, EnemyEntity>): void {
    let n = 0;
    for (const key in enemies) {
      if (enemies[key] !== undefined) n++;
    }
    let stale = n !== sortedIds.length;
    if (!stale) {
      for (let i = 0; i < sortedIds.length; i++) {
        const id = sortedIds[i];
        if (id === undefined || enemies[id] === undefined) {
          stale = true;
          break;
        }
      }
    }
    if (!stale) return;

    _stats.rebuilds++;
    sortedIds.length = 0;
    for (const key in enemies) {
      if (enemies[key] !== undefined) sortedIds.push(key);
    }
    sortedIds.sort();
    for (const id of idHash.keys()) {
      if (enemies[id] === undefined) idHash.delete(id);
    }
    for (const id of spawnAt.keys()) {
      if (enemies[id] === undefined) spawnAt.delete(id);
    }
  }

  /**
   * Deterministic wander heading.
   *
   * A hash rather than an RNG draw: see the module header. Mixed with the wander
   * phase so the heading changes on a schedule every peer agrees on.
   */
  function wanderAngle(id: string, tick: number): number {
    let h = idHash.get(id);
    if (h === undefined) {
      h = hashString(id);
      idHash.set(id, h);
    }
    const phase = Math.floor(tick / WANDER_PERIOD_TICKS);
    let z = (h ^ Math.imul(phase + 1, 0x9e3779b9)) >>> 0;
    z ^= z >>> 15;
    z = Math.imul(z, 0x2c1b3c6d) >>> 0;
    z ^= z >>> 12;
    return ((z >>> 0) / 0x1_0000_0000) * Math.PI * 2;
  }

  function anchorFor(e: EnemyEntity): { x: number; y: number } {
    let a = spawnAt.get(e.id);
    if (a === undefined) {
      a = { x: e.x, y: e.y };
      spawnAt.set(e.id, a);
    }
    return a;
  }

  // -------------------------------------------------------------------------
  // Target selection
  // -------------------------------------------------------------------------

  /** Scan accumulator. Instance-scoped so the closure below allocates nothing. */
  let bestPlayer: PlayerState | null = null;
  let bestD2 = 0;

  function considerPlayer(p: PlayerState): void {
    const dx = p.x - input.x;
    const dy = p.y - input.y;
    const d2 = dx * dx + dy * dy;
    const best = bestPlayer;
    if (best === null || d2 < bestD2) {
      bestPlayer = p;
      bestD2 = d2;
      return;
    }
    // TIE-BREAK: strictly the lower seat number, never iteration order. Two
    // equidistant players is not a rare case — it happens whenever a pair walks
    // into a room together — and resolving it by whichever bucket the spatial
    // index happened to visit first is a desync waiting for a reconnect to
    // reorder the record.
    if (d2 === bestD2 && p.num < best.num) bestPlayer = p;
  }

  /**
   * Nearest eligible player within `radius`, ties broken by seat.
   *
   * `queryNearest` first: its expanding-ring search bails as soon as no unscanned
   * ring could beat the current best, so "nobody nearby" is answered without
   * touching the rest of the world. Only when it finds someone is the exact,
   * tie-stable pass run — and that pass is allocation-free too.
   */
  function nearestPlayer(radius: number): PlayerState | null {
    if (playerHash.queryNearest(input.x, input.y, radius) === null) return null;
    bestPlayer = null;
    bestD2 = 0;
    playerHash.forEachInCircle(input.x, input.y, radius, considerPlayer);
    return bestPlayer;
  }

  // -------------------------------------------------------------------------
  // Acting
  // -------------------------------------------------------------------------

  function fireAt(s: GameState, e: EnemyEntity, def: EnemyDef, target: PlayerState, count: number, speed: number, damage: number): void {
    const dx = target.x - e.x;
    const dy = target.y - e.y;
    const len = Math.hypot(dx, dy);
    if (len <= 1e-6) return;
    for (let k = 0; k < count; k++) {
      // Fan a volley so a boss's extra projectiles read as extra projectiles.
      const spread = count === 1 ? 0 : (k - (count - 1) / 2) * 0.14;
      const cos = Math.cos(spread);
      const sin = Math.sin(spread);
      const ux = (dx / len) * cos - (dy / len) * sin;
      const uy = (dx / len) * sin + (dy / len) * cos;
      const id = mintEntityId(s);
      s.world.projectiles[id] = {
        id,
        x: e.x,
        y: e.y,
        vx: ux * speed,
        vy: uy * speed,
        damage,
        element: def.element,
        owner: NO_SEAT,
        hostile: true,
        expiresAt: asTick(s.world.tick + BALANCE.combat.projectileLifetimeTicks),
      };
    }
  }

  /**
   * `stepMove` wants a facing, which enemies do not store (their sprite faces
   * their velocity). One reused scratch supplies it and keeps the call
   * allocation-free apart from `stepMove`'s own result.
   */
  const from = { x: 0, y: 0, facing: 'down' as const };
  const stepInput = { dx: 0, dy: 0, dtMs: TICK_MS };

  /** Move one enemy through the SAME stepper players use, so an enemy is stopped
   *  by exactly the tiles that stop a player — including wall-sliding. */
  function moveEnemy(e: EnemyEntity, dx: number, dy: number, speed: number, solid: SolidAt): void {
    from.x = e.x;
    from.y = e.y;
    stepInput.dx = dx;
    stepInput.dy = dy;
    const r = stepMove(from, stepInput, speed, solid);
    e.x = r.x;
    e.y = r.y;
  }

  // -------------------------------------------------------------------------
  // Respawn
  // -------------------------------------------------------------------------

  function spawnableFor(s: GameState, land: LandIndex): EnemyId[] {
    const biome = s.world.lands[land]?.biome;
    if (biome === undefined) return [];
    const night = isNight(s);
    const out: EnemyId[] = [];
    // Canonical id order, not `Object.keys(ENEMIES)`, so the weighted pick reads
    // the same table in the same order on every peer.
    for (const id of ENEMY_IDS) {
      const def = ENEMIES[id];
      if (def.isBoss === true || def.weight <= 0) continue;
      if (!def.biomes.includes(biome)) continue;
      // `isNight` is the one source of truth for the clock; comparing
      // `timeOfDay` here would be a second answer, and two answers is a bug the
      // player experiences as a graveyard that is empty in the dark.
      if (def.nocturnal === true && !night) continue;
      out.push(id);
    }
    return out;
  }

  function topUpLands(s: GameState, tick: Tick): void {
    _stats.spawnPasses++;
    perLand.fill(0);
    for (const key in s.world.enemies) {
      const e = s.world.enemies[key];
      if (e === undefined) continue;
      if (e.land >= 0 && e.land < LAND_COUNT) perLand[e.land] = (perLand[e.land] ?? 0) + 1;
    }

    const rng = ctx.rng();
    const [lo, hi] = BALANCE.world.enemiesPerLand;
    const cap = BALANCE.world.maxEnemiesPerLand;

    for (let i = 0; i < LAND_COUNT; i++) {
      const land = s.world.lands[i];
      // Owned parcels only. Populating land the players have never bought means
      // spending the host's budget simulating enemies nobody can see.
      if (land === undefined || !land.owned) continue;
      const have = perLand[i] ?? 0;
      if (have >= cap) continue;
      const want = Math.min(cap, hi > lo ? rng.int(lo, hi + 1) : lo);
      if (have >= want) continue;

      const candidates = spawnableFor(s, asLandIndex(i));
      if (candidates.length === 0) continue;
      const weighted = candidates.map((id) => ({ value: id, weight: ENEMIES[id].weight }));

      const originX = (i % LAND_GRID_SIZE) * LAND_SPAN_PX;
      const originY = Math.floor(i / LAND_GRID_SIZE) * LAND_SPAN_PX;

      for (let n = have; n < want; n++) {
        const pick = rng.weighted(weighted);
        const def = ENEMIES[pick];
        // Bounded attempts: a heavily watered parcel must not loop forever.
        let x = 0;
        let y = 0;
        let placed = false;
        for (let attempt = 0; attempt < 8 && !placed; attempt++) {
          x = originX + rng.range(TILE_SIZE, LAND_SPAN_PX - TILE_SIZE);
          y = originY + rng.range(TILE_SIZE, LAND_SPAN_PX - TILE_SIZE);
          placed = !collision.solidAt(Math.floor(x / TILE_SIZE), Math.floor(y / TILE_SIZE));
        }
        if (!placed) continue;
        const id = mintEntityId(s);
        s.world.enemies[id] = {
          id,
          def: pick,
          x,
          y,
          vx: 0,
          vy: 0,
          hp: def.hp,
          land: asLandIndex(i),
          ai: 'idle',
          target: null,
          nextAttackAt: asTick(tick),
          phase: 0,
          fromWave: 0,
        };
      }
    }
  }

  // -------------------------------------------------------------------------
  // The tick
  // -------------------------------------------------------------------------

  return {
    name: 'EnemyAiSystem',
    handles,
    _stats,

    update(tick: Tick): void {
      if (!ctx.isHost()) return;
      const s = ctx.store.state;

      syncPlayers(s);
      syncRoster(s.world.enemies);

      const period = BALANCE.world.enemySpawnPeriodTicks;
      const doSpawn = tick > 0 && tick % period === 0;

      ctx.store.txn('ai:tick', () => {
        for (let i = 0; i < sortedIds.length; i++) {
          const id = sortedIds[i];
          if (id === undefined) continue;
          const e = s.world.enemies[id];
          if (e === undefined) continue;

          const def = ENEMIES[e.def];
          const stats = enemyStats(def, e.phase);
          const profile = def.ai;

          const knocked = Math.hypot(e.vx, e.vy) >= KNOCKBACK_FLOOR;
          const solid = profile.kind === 'flyer' ? NO_SOLID : collision.solidAt;

          input.x = e.x;
          input.y = e.y;

          // Bail-out: an idle enemy with no player anywhere near cannot do
          // anything a player could observe, and there may be hundreds of them.
          if (!knocked && e.ai === 'idle') {
            if (playerHash.queryNearest(e.x, e.y, profile.aggroRange * TILE_SIZE + BAIL_MARGIN_PX) === null) {
              _stats.skipped++;
              continue;
            }
          }
          _stats.evaluated++;

          if (knocked) {
            const len = Math.hypot(e.vx, e.vy);
            moveEnemy(e, e.vx / len, e.vy / len, len, solid);
            e.vx *= KNOCKBACK_DECAY;
            e.vy *= KNOCKBACK_DECAY;
            if (Math.hypot(e.vx, e.vy) < KNOCKBACK_FLOOR) {
              e.vx = 0;
              e.vy = 0;
            }
            input.x = e.x;
            input.y = e.y;
          }

          const anchor = anchorFor(e);
          const target = nearestPlayer(profile.aggroRange * TILE_SIZE);
          if (target === null) {
            input.target = null;
          } else {
            scratchTarget.id = target.id as unknown as EntityId;
            scratchTarget.x = target.x;
            scratchTarget.y = target.y;
            input.target = scratchTarget;
          }

          input.profile = profile;
          input.state = e.ai;
          input.spawnX = anchor.x;
          input.spawnY = anchor.y;
          input.hpFrac = def.hp > 0 ? e.hp / def.hp : 1;
          input.tick = tick;
          input.nextAttackAt = e.nextAttackAt;
          input.attackRangePx = stats.attackRange * TILE_SIZE;
          input.wanderAngle = wanderAngle(id, tick);

          decide(input, decision);

          const next: AiState = decision.nextState;
          e.ai = next;
          e.target = target === null ? null : (target.id as unknown as EntityId);

          if (decision.attack !== null && target !== null) {
            const period2 = Math.max(1, Math.round(profile.attackPeriodTicks / Math.max(0.1, stats.attackSpeed)));
            e.nextAttackAt = asTick(tick + period2);
            if (firesProjectiles(profile)) {
              const speed = (profile.projectile?.speed ?? 180) * Math.max(0.1, stats.projectileSpeed);
              fireAt(s, e, def, target, Math.max(1, Math.round(stats.projectileCount)), speed, stats.attackDamage);
            } else {
              const dealt = resolver.hurtPlayer(target, stats.attackDamage);
              if (dealt > 0 && stats.lifesteal > 0) {
                e.hp = Math.min(def.hp, e.hp + Math.max(1, Math.round(dealt * stats.lifesteal)));
              }
            }
          }

          if (decision.move.x !== 0 || decision.move.y !== 0) {
            moveEnemy(e, decision.move.x, decision.move.y, profile.speed * Math.max(0, stats.moveSpeed), solid);
          }
        }

        if (doSpawn) topUpLands(s, tick);
      });
    },

    destroy(): void {
      playerHash.clear();
      indexedPlayers.clear();
      idHash.clear();
      spawnAt.clear();
      sortedIds.length = 0;
    },
  };
}
