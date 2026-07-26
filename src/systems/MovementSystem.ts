/**
 * Authoritative movement, energy regeneration and land tracking.
 *
 * Handles: Move, Dash.
 * Emits:   nothing directly — movement is observed through state, and emitting
 *          an event per player per tick would swamp the bus for no consumer.
 * Mutates: players.<id>.{x,y,facing,land,energy,health,cooldowns,stats}
 */

import type { Command, DashCmd, MoveCmd } from '../core/Commands';
import { type Result, Ok, Err, asLandIndex, asTick } from '../core/types';
import type { System, SystemCtx } from '../core/System';
import type { CommandKind } from '../core/Commands';
import type { Tick } from '../core/types';
import { BALANCE } from '../data/balance';
import { clampDt, stepMove, type SolidAt } from './movement/step';
import { landAt } from '../world/worldgen';
import { TICKS_PER_SECOND } from '../core/System';

/**
 * Blocking geometry, injected.
 *
 * Water, cliffs and blocking structures all come from elsewhere — worldgen for
 * water, BuildSystem for structures — and this system has no business reaching
 * into either. Injection also means the movement tests need no world at all.
 */
export interface Collision {
  solidAt: SolidAt;
}

const OPEN_WORLD: Collision = { solidAt: () => false };

export function createMovementSystem(ctx: SystemCtx, collision: Collision = OPEN_WORLD): System {
  const handles: readonly CommandKind[] = ['Move', 'Dash'];

  /** Tick each player last took damage, for the regen delay. */
  const lastHurtAt = new Map<string, Tick>();

  function handleMove(cmd: MoveCmd, by: string): Result {
    const s = ctx.store.state;
    const p = s.players[by];
    if (p === undefined) return Err('notFound');
    if (p.health <= 0) return Err('wrongState');

    // Reject rather than clamp a nonsensical dt: a client sending garbage
    // timing is either broken or probing, and silently accepting a clamped
    // value hides both.
    const dt = clampDt(cmd.dt);
    if (dt <= 0) return Err('malformed');
    if (!Number.isFinite(cmd.dx) || !Number.isFinite(cmd.dy)) return Err('malformed');

    const speed = BALANCE.player.baseSpeed;
    const result = stepMove(p, { dx: cmd.dx, dy: cmd.dy, dtMs: dt }, speed, collision.solidAt);

    ctx.store.txn('move', () => {
      p.x = result.x;
      p.y = result.y;
      // Facing comes from the host's own computation, not the client's claim,
      // so a client cannot face a direction its input does not imply — which
      // matters because facing decides what an attack can reach.
      p.facing = result.facing;
      p.land = landAt(result.x, result.y);
      p.lastSeenAt = s.world.tick;
      if (result.travelled > 0) {
        p.stats.stepsTaken += Math.round(result.travelled);
      }
    });
    return Ok(undefined);
  }

  function handleDash(cmd: DashCmd, by: string): Result {
    const s = ctx.store.state;
    const p = s.players[by];
    if (p === undefined) return Err('notFound');
    if (p.health <= 0) return Err('wrongState');

    const ready = p.cooldowns['dash'] ?? 0;
    if (s.world.tick < ready) return Err('onCooldown');

    const dir = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }[cmd.facing];
    const dx = dir[0] ?? 0;
    const dy = dir[1] ?? 0;
    const result = stepMove(
      p,
      { dx, dy, dtMs: (BALANCE.player.dashTicks / TICKS_PER_SECOND) * 1000 },
      BALANCE.player.dashSpeed,
      collision.solidAt,
    );

    ctx.store.txn('dash', () => {
      p.x = result.x;
      p.y = result.y;
      p.facing = cmd.facing;
      p.land = landAt(result.x, result.y);
      p.cooldowns['dash'] = asTick(s.world.tick + BALANCE.player.dashCooldownTicks);
    });
    return Ok(undefined);
  }

  return {
    name: 'MovementSystem',
    handles,

    init(): void {
      // Regen is suppressed for a moment after damage, so combat has stakes.
      // Tracked here rather than in state because it is derivable and would
      // otherwise be one more field to serialize and migrate.
      ctx.bus.on('PlayerDamaged', (ev) => {
        lastHurtAt.set(ev.player, ctx.store.state.world.tick);
      });
    },

    handle(cmd: Command, by: string): Result {
      switch (cmd.t) {
        case 'Move':
          return handleMove(cmd, by);
        case 'Dash':
          return handleDash(cmd, by);
        default:
          return Err('malformed');
      }
    },

    update(tick: Tick, dtMs: number): void {
      // Regeneration is host-authoritative: a client that regenerated locally
      // would drift upward from the host's value on every tick and be corrected
      // on every sync, which reads as flickering vitals.
      if (!ctx.isHost()) return;

      const perTick = dtMs / 1000;
      const s = ctx.store.state;
      ctx.store.txn('regen', () => {
        for (const p of Object.values(s.players)) {
          if (!p.connected || p.health <= 0) continue;

          const hurtAt = lastHurtAt.get(p.id) ?? asTick(0);
          const canRegen = tick - hurtAt >= BALANCE.player.regenDelayTicks;

          if (p.energy < p.maxEnergyBase) {
            p.energy = Math.min(p.maxEnergyBase, p.energy + BALANCE.player.energyRegenPerSec * perTick);
          }
          if (canRegen && p.health < p.maxHealthBase) {
            p.health = Math.min(p.maxHealthBase, p.health + BALANCE.player.healthRegenPerSec * perTick);
          }
          // Land is refreshed here as well as on move, so a player teleported by
          // a scroll or a respawn cannot end up with a stale land — which would
          // silently break interest management for them.
          const land = landAt(p.x, p.y);
          if (p.land !== land) p.land = asLandIndex(land);
        }
      });
    },

    destroy(): void {
      lastHurtAt.clear();
    },
  };
}
