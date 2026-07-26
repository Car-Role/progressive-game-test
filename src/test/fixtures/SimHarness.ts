/**
 * Headless simulation harness. FROZEN after Wave 0.
 *
 * This is the tool that makes ~120 system-integration tests cheap: it boots a
 * real StateStore, EventBus, CommandQueue and SystemRegistry with no Phaser, no
 * canvas and no network, then lets a test push commands and step ticks.
 *
 * Every Wave-2 system agent is handed this plus a one-page contract, and can
 * test its system in isolation without knowing anything about the others.
 */

import { CommandQueue } from '../../core/CommandQueue';
import { EventBus } from '../../core/EventBus';
import { SystemRegistry } from '../../core/SystemRegistry';
import { Rng } from '../../core/Rng';
import { StateStore } from '../../state/StateStore';
import { createGameState, createPlayer } from '../../state/createState';
import { asPlayerId, asPlayerNum, type PlayerId } from '../../core/types';
import type { Command } from '../../core/Commands';
import type { GameEvent, GameEventKind } from '../../core/Events';
import type { SystemCtx, SystemFactory } from '../../core/System';
import type { GameState } from '../../state/GameState';

export interface SimOptions {
  seed?: number;
  /** Extra players beyond the host, for shared-world tests. */
  players?: number;
  /** false to simulate being a non-authoritative client. */
  isHost?: boolean;
  systems?: readonly SystemFactory[];
}

export class SimHarness {
  readonly store: StateStore;
  readonly bus: EventBus;
  readonly queue: CommandQueue;
  readonly registry: SystemRegistry;
  /** Every event emitted since construction, in order. */
  readonly events: GameEvent[] = [];

  private rngInstance: Rng;

  constructor(opts: SimOptions = {}) {
    const seed = opts.seed ?? 12345;
    const state = createGameState(seed);
    state.runtime.isHost = opts.isHost ?? true;

    for (let i = 2; i <= (opts.players ?? 1); i++) {
      const id = asPlayerId(`p${i}`);
      state.players[id] = createPlayer({ id, num: asPlayerNum(i), name: `Player ${i}` });
    }

    this.store = new StateStore(state);
    this.bus = new EventBus();
    this.queue = new CommandQueue();
    this.rngInstance = Rng.deserialize(state.world.rng);

    // Capture every event for assertions. Registered before systems so nothing
    // emitted during init is missed.
    this.bus.onAny((ev) => {
      this.events.push(ev);
    });

    const ctx: SystemCtx = {
      store: this.store,
      bus: this.bus,
      // Systems get the live generator, and its state is written back to the
      // store on every tick so a snapshot mid-run restores the exact stream.
      rng: () => this.rngInstance,
      isHost: () => this.store.state.runtime.isHost,
      dispatch: (cmd: Command) => this.queue.push(cmd, this.store.state.runtime.localId),
    };

    this.registry = new SystemRegistry({ store: this.store, bus: this.bus, queue: this.queue, ctx });
    for (const factory of opts.systems ?? []) this.registry.register(factory);
    this.registry.finalize();
  }

  get state(): GameState {
    return this.store.state;
  }

  get me(): PlayerId {
    return this.store.state.runtime.localId;
  }

  /** Queue a command as a given player, defaulting to the local one. */
  send(cmd: Command, by: PlayerId = this.me): this {
    this.queue.push(cmd, by);
    return this;
  }

  /** Advance N deterministic ticks, persisting RNG state each tick. */
  tick(n = 1): this {
    for (let i = 0; i < n; i++) {
      this.registry.tick();
      this.store.state.world.rng = this.rngInstance.serialize();
    }
    return this;
  }

  /** Send a command and immediately step one tick. The common test shape. */
  do(cmd: Command, by: PlayerId = this.me): this {
    return this.send(cmd, by).tick(1);
  }

  // -------------------------------------------------------------------------
  // Assertions helpers
  // -------------------------------------------------------------------------

  /** All events of a kind, newest last. */
  emitted<K extends GameEventKind>(kind: K): Extract<GameEvent, { e: K }>[] {
    return this.events.filter((e) => e.e === kind) as Extract<GameEvent, { e: K }>[];
  }

  /** The last event of a kind, or undefined. */
  last<K extends GameEventKind>(kind: K): Extract<GameEvent, { e: K }> | undefined {
    const all = this.emitted(kind);
    return all[all.length - 1];
  }

  /** Rejections, which are the interesting negative-path assertion. */
  rejections(): Extract<GameEvent, { e: 'Rejected' }>[] {
    return this.emitted('Rejected');
  }

  clearEvents(): this {
    this.events.length = 0;
    return this;
  }

  /** Total count of an item across a player's inventory. */
  countItem(item: string, who: PlayerId = this.me): number {
    const p = this.store.state.players[who];
    if (p === undefined) return 0;
    let total = 0;
    for (const slot of p.inventory) {
      if (slot !== null && slot.item === item) total += slot.n;
    }
    return total;
  }

  /** Put items directly into a player's inventory, bypassing validation. */
  giveItem(item: string, n: number, who: PlayerId = this.me): this {
    this.store.txn('test:giveItem', (s) => {
      const p = s.players[who];
      if (p === undefined) return;
      const existing = p.inventory.findIndex((sl) => sl !== null && sl.item === item);
      if (existing >= 0) {
        const slot = p.inventory[existing];
        if (slot !== null && slot !== undefined) slot.n += n;
        return;
      }
      const empty = p.inventory.indexOf(null);
      if (empty >= 0) p.inventory[empty] = { item: item as never, n };
    });
    return this;
  }

  /**
   * Assert nothing is left dangling at the end of a test.
   *
   * A non-empty event queue means a listener re-emitted without settling, which
   * is the earliest visible symptom of a feedback loop.
   */
  assertSettled(): void {
    if (this.bus.queued !== 0) {
      throw new Error(`Event queue not drained: ${this.bus.queued} events pending`);
    }
    if (this.queue.size !== 0) {
      throw new Error(`Command queue not drained: ${this.queue.size} commands pending`);
    }
  }

  /**
   * Scan every numeric field in world state for NaN or Infinity.
   *
   * Asserted by the 10,000-tick soak. NaN propagates silently through
   * arithmetic and poisons a save irrecoverably, so it must be caught the tick
   * it appears, not when a player reloads.
   */
  assertNoNaN(): void {
    const bad: string[] = [];
    const walk = (v: unknown, path: string, depth: number): void => {
      if (depth > 12) return;
      if (typeof v === 'number') {
        if (!Number.isFinite(v)) bad.push(`${path} = ${v}`);
        return;
      }
      if (v === null || typeof v !== 'object') return;
      for (const [k, child] of Object.entries(v as Record<string, unknown>)) {
        walk(child, `${path}.${k}`, depth + 1);
      }
    };
    walk(this.store.state.world, 'world', 0);
    walk(this.store.state.players, 'players', 0);
    if (bad.length > 0) {
      throw new Error(`Non-finite numbers in state:\n  ${bad.join('\n  ')}`);
    }
  }

  destroy(): void {
    this.registry.destroy();
    this.bus.removeAll();
  }
}

/** Convenience for the common single-system test. */
export function simWith(factory: SystemFactory, opts: SimOptions = {}): SimHarness {
  return new SimHarness({ ...opts, systems: [factory] });
}
