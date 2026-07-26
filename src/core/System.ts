/**
 * The system contract. FROZEN after Wave 0.
 *
 * Every piece of game logic is a System: a small, headless, deterministic unit
 * that handles a declared set of Commands, mutates a declared set of state
 * paths, and emits GameEvents. Systems never import Phaser (eslint-enforced),
 * never read `Math.random`, and never call each other directly.
 *
 * The last point is the important one. Systems communicate through state,
 * Commands and Events only. That is what allowed nine of them to be written
 * concurrently by independent agents, each handed nothing but this interface,
 * the frozen state shape, and a list of the commands it owns.
 */

import type { Command, CommandKind } from './Commands';
import type { Json, Result, Tick } from './types';
import type { GameState } from '../state/GameState';
import type { EventBus } from './EventBus';
import type { Rng } from './Rng';

/**
 * Everything a system is allowed to reach. Passed in at construction rather
 * than imported, so a test can hand a system a fabricated context and assert on
 * it without booting the game.
 */
export interface SystemCtx {
  /** The live state tree. Systems mutate it through `store.txn`. */
  readonly store: StateStoreLike;
  readonly bus: EventBus;
  /**
   * The shared-world RNG. The ONLY randomness source available to systems, so
   * that two peers replaying the same commands reach the same state.
   */
  readonly rng: () => Rng;
  /** True on the authoritative peer. Systems that mutate the shared world must
   *  check this — a client running enemy AI locally would desync instantly. */
  readonly isHost: () => boolean;
  /** Enqueue a command. Used by systems that trigger follow-up intents. */
  readonly dispatch: (cmd: Command) => void;
}

/**
 * The slice of StateStore a system needs.
 *
 * Declared structurally here rather than importing StateStore to keep the
 * dependency pointing one way (store -> nothing) and avoid a cycle.
 */
export interface StateStoreLike {
  readonly state: GameState;
  /** Monotonic version, bumped on every mutation. UI reactivity keys off it. */
  readonly version: number;
  /** Wrap a mutation so the version bumps exactly once for the whole change. */
  txn<T>(label: string, fn: (s: GameState) => T): T;
}

export interface System {
  /** Stable identifier, used in TICK_ORDER and in profiling output. */
  readonly name: string;

  /**
   * Commands this system handles. Declared as data so the registry can build a
   * dispatch table and — more usefully — so a startup assertion can catch a
   * command handled by two systems, or by none.
   */
  readonly handles: readonly CommandKind[];

  /** One-time setup: subscribe to events, build caches. */
  init?(): void;

  /**
   * Advance the simulation by one fixed tick.
   *
   * `dtMs` is the fixed step, not the real frame time. A variable step would
   * make the simulation non-deterministic and break both replay and
   * multiplayer convergence.
   */
  update?(tick: Tick, dtMs: number): void;

  /**
   * Apply one command. Return `Err` to reject; do NOT throw.
   *
   * Rejection must carry a reason because a refused command has to be
   * explained back to the player who issued it, possibly across the network.
   * A thrown error cannot cross the wire and would abort the rest of the tick.
   */
  handle?(cmd: Command, by: string): Result;

  /**
   * Optional private state that is not part of GameState but must survive a
   * host migration — for example a system's internal cooldown wheel. Kept
   * separate from GameState so that GameState stays the clean save format.
   */
  serialize?(): Json;
  deserialize?(data: Json): void;

  /** Release listeners and pooled objects. */
  destroy?(): void;
}

/** Systems are constructed by factory, never by `new`, so the registry can wire
 *  the context uniformly and a test can substitute a partial context. */
export type SystemFactory = (ctx: SystemCtx) => System;

/**
 * Fixed simulation step.
 *
 * 50ms (20Hz) rather than matching the render framerate: it is fast enough that
 * movement and combat feel responsive after interpolation, slow enough that a
 * host can afford full AI and automation passes, and it makes the network's
 * 50ms position-sync tier exactly one tick.
 */
export const TICK_MS = 50;
export const TICKS_PER_SECOND = 1000 / TICK_MS;

/**
 * Ceiling on catch-up ticks in one frame.
 *
 * After a tab is backgrounded the accumulated time can be minutes. Without a
 * cap the game would freeze while simulating it all, then apply it at once;
 * with a cap it simply loses the missed time, which is the correct trade for a
 * co-op game where the host's clock is authoritative anyway.
 */
export const MAX_CATCHUP_TICKS = 5;

export const secondsToTicks = (s: number): number => Math.round(s * TICKS_PER_SECOND);
export const ticksToSeconds = (t: number): number => t / TICKS_PER_SECOND;
