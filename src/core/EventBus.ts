/**
 * Typed pub/sub for GameEvents. FROZEN after Wave 0.
 *
 * Systems emit; the view, audio, UI, quest and feat layers listen. That one-way
 * flow is what keeps the simulation headless and independently testable.
 *
 * Two design choices worth explaining:
 *
 *  1. Emission is DEFERRED by default. `emit` appends to a queue that is
 *     drained once per tick by the registry, rather than calling listeners
 *     synchronously. Synchronous dispatch would let a listener mutate state
 *     mid-system — e.g. a quest handler granting an item while HarvestSystem is
 *     still iterating a drop table — which produces order-dependent bugs that
 *     are almost impossible to reproduce. Deferred dispatch makes the tick a
 *     clean two-phase operation: systems mutate, then listeners react.
 *
 *  2. Listeners must not emit into the same drain pass. Events raised during a
 *     drain are queued for the NEXT drain, with a depth guard, so a listener
 *     that reacts to its own event cannot spin forever.
 */

import type { GameEvent, GameEventKind, EventOf } from './Events';

export type Listener<K extends GameEventKind> = (event: EventOf<K>) => void;
export type AnyListener = (event: GameEvent) => void;
export type Unsubscribe = () => void;

/** Cap on consecutive drain passes before we conclude a listener loop exists. */
const MAX_DRAIN_PASSES = 8;

export class EventBus {
  private readonly byKind = new Map<GameEventKind, Set<AnyListener>>();
  private readonly wildcards = new Set<AnyListener>();
  private queue: GameEvent[] = [];
  private draining = false;
  /** Buffers events emitted *during* a drain so they land in the next pass. */
  private pending: GameEvent[] = [];

  on<K extends GameEventKind>(kind: K, fn: Listener<K>): Unsubscribe {
    let set = this.byKind.get(kind);
    if (set === undefined) {
      set = new Set();
      this.byKind.set(kind, set);
    }
    const wrapped = fn as AnyListener;
    set.add(wrapped);
    return () => {
      set?.delete(wrapped);
    };
  }

  /**
   * Subscribe to several kinds at once. Quest and feat systems listen to a
   * dozen kinds each; without this they would accumulate a dozen unsubscribes.
   */
  onMany(kinds: readonly GameEventKind[], fn: AnyListener): Unsubscribe {
    const offs = kinds.map((k) => this.on(k, fn as Listener<GameEventKind>));
    return () => {
      for (const off of offs) off();
    };
  }

  /** Every event. Used by the debug overlay and the network event forwarder. */
  onAny(fn: AnyListener): Unsubscribe {
    this.wildcards.add(fn);
    return () => {
      this.wildcards.delete(fn);
    };
  }

  once<K extends GameEventKind>(kind: K, fn: Listener<K>): Unsubscribe {
    const off = this.on(kind, ((ev: EventOf<K>) => {
      off();
      fn(ev);
    }) as Listener<K>);
    return off;
  }

  /** Queue an event for the next drain. */
  emit(event: GameEvent): void {
    if (this.draining) this.pending.push(event);
    else this.queue.push(event);
  }

  /**
   * Dispatch immediately, bypassing the queue.
   *
   * Reserved for the network layer replaying host-authored events on a client,
   * where ordering relative to local systems is already decided by the host and
   * deferring would introduce a one-tick lag on every remote action.
   */
  emitNow(event: GameEvent): void {
    this.dispatch(event);
  }

  /**
   * Drain the queue. Called once per tick by SystemRegistry, after all systems
   * have run.
   *
   * Returns the number of events dispatched, which the debug overlay graphs —
   * a runaway event count is the earliest visible symptom of a feedback loop.
   */
  drain(): number {
    if (this.draining) return 0;
    this.draining = true;
    let dispatched = 0;
    let passes = 0;
    try {
      let batch = this.queue;
      this.queue = [];
      while (batch.length > 0) {
        for (const ev of batch) {
          this.dispatch(ev);
          dispatched++;
        }
        passes++;
        if (passes >= MAX_DRAIN_PASSES) {
          if (this.pending.length > 0) {
            console.warn(
              `EventBus: ${this.pending.length} events still queued after ${MAX_DRAIN_PASSES} passes; ` +
                `a listener is probably re-emitting. Deferring to next tick.`,
            );
            this.queue = this.pending;
            this.pending = [];
          }
          break;
        }
        batch = this.pending;
        this.pending = [];
      }
    } finally {
      this.draining = false;
    }
    return dispatched;
  }

  private dispatch(event: GameEvent): void {
    const set = this.byKind.get(event.e);
    if (set !== undefined) {
      // Copy before iterating: a listener may unsubscribe itself, and mutating
      // a Set during iteration silently skips entries.
      for (const fn of [...set]) this.safeCall(fn, event);
    }
    for (const fn of [...this.wildcards]) this.safeCall(fn, event);
  }

  /**
   * A throwing listener must not abort the remaining listeners or the tick.
   * A broken tooltip should not stop the simulation.
   */
  private safeCall(fn: AnyListener, event: GameEvent): void {
    try {
      fn(event);
    } catch (err) {
      console.error(`EventBus listener threw on '${event.e}':`, err);
    }
  }

  /** Number of events waiting. Asserted to be 0 at the end of a test tick. */
  get queued(): number {
    return this.queue.length + this.pending.length;
  }

  /** Drop queued events without dispatching. Used when loading a save. */
  clearQueue(): void {
    this.queue = [];
    this.pending = [];
  }

  /** Remove all listeners. Scene shutdown only. */
  removeAll(): void {
    this.byKind.clear();
    this.wildcards.clear();
    this.clearQueue();
  }
}
