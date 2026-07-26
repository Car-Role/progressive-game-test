/**
 * The state container. FROZEN after Wave 0.
 *
 * One store, one tree, one version counter. Systems mutate through `txn`; the UI
 * reads through selectors and re-renders when `version` changes; the network
 * layer diffs successive snapshots.
 *
 * Mutation is direct rather than immutable-with-copy. That is a deliberate
 * trade: the state tree contains thousands of entities and is touched dozens of
 * times per tick, so structural copying on every mutation would dominate the
 * frame budget. Immutability is instead enforced where it actually pays —
 * `toSnapshot` deep-copies, `diff` compares snapshots, and data tables are
 * `DeepReadonly`.
 */

import type { GameState, PersistentState, RuntimeState } from './GameState';
import type { StateStoreLike } from '../core/System';

/** Recorded mutation, for the debug overlay and for post-mortem on a desync. */
export interface TxnRecord {
  label: string;
  version: number;
  tick: number;
}

export class StateStore implements StateStoreLike {
  private _state: GameState;
  private _version = 0;
  private depth = 0;
  private readonly history: TxnRecord[] = [];
  private historyLimit = 256;
  private listeners = new Set<(version: number) => void>();

  constructor(initial: GameState) {
    this._state = initial;
  }

  get state(): GameState {
    return this._state;
  }

  get version(): number {
    return this._version;
  }

  get world() {
    return this._state.world;
  }

  get players() {
    return this._state.players;
  }

  get runtime(): RuntimeState {
    return this._state.runtime;
  }

  /**
   * Run a mutation and bump the version exactly once.
   *
   * Nesting is supported and collapses: a system that calls a helper which
   * itself opens a transaction produces one version bump, not two. Without
   * this, the UI's per-frame change check would fire on partially-applied
   * state — for example after an item was removed from a slot but before it was
   * added to its destination.
   */
  txn<T>(label: string, fn: (s: GameState) => T): T {
    this.depth++;
    try {
      return fn(this._state);
    } finally {
      this.depth--;
      if (this.depth === 0) {
        this._version++;
        this.record(label);
        this.notify();
      }
    }
  }

  /**
   * Replace the persistent half wholesale, preserving `runtime`.
   *
   * Used by load, reconnect, resync and host migration. `runtime` is preserved
   * on purpose: it holds who this peer is and whether it is the host, and
   * copying those from an incoming snapshot is precisely how a restored save
   * ends up believing it is still the authority.
   */
  replacePersistent(next: PersistentState, label = 'replacePersistent'): void {
    this._state = { ...next, runtime: this._state.runtime };
    this._version++;
    this.record(label);
    this.notify();
  }

  /** Mutate local session facts. Never serialized, but UI reads it. */
  patchRuntime(patch: Partial<RuntimeState>, label = 'patchRuntime'): void {
    this._state.runtime = { ...this._state.runtime, ...patch };
    this._version++;
    this.record(label);
    this.notify();
  }

  /**
   * Subscribe to version changes.
   *
   * Coarse by design: listeners get "something changed" and re-evaluate their
   * own selectors, rather than the store tracking per-path subscriptions. With
   * at most a handful of open panels, a few dozen memoized selector evaluations
   * per frame is cheaper than maintaining a dependency graph — and far less
   * code to get wrong.
   */
  subscribe(fn: (version: number) => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private notify(): void {
    for (const fn of [...this.listeners]) {
      try {
        fn(this._version);
      } catch (err) {
        console.error('StateStore subscriber threw:', err);
      }
    }
  }

  private record(label: string): void {
    this.history.push({ label, version: this._version, tick: this._state.world.tick });
    if (this.history.length > this.historyLimit) this.history.shift();
  }

  /** Most recent mutations, newest last. Read by the debug overlay. */
  get recentTxns(): readonly TxnRecord[] {
    return this.history;
  }

  /** True while inside a transaction. Asserted by systems that must not nest. */
  get inTxn(): boolean {
    return this.depth > 0;
  }
}
