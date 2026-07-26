/**
 * The Panel base class and the UI context. FROZEN after Wave 0.
 *
 * The contract that makes twelve panels writable in parallel by independent
 * agents, each knowing nothing about the systems behind their panel:
 *
 *     Panel  --reads-->   selectors/*(GameState)    pure, no Phaser, no systems
 *     Panel  --writes-->  Command                  typed, host-validated
 *     Panel  --listens--> GameEvent                toasts, dialogue, level-up
 *
 * A Panel may not import from `src/systems/**`; eslint enforces it. That is the
 * whole reason `CraftingPanel` can be built without reading `CraftingSystem`.
 */

import type { Command } from '../core/Commands';
import type { EventBus } from '../core/EventBus';
import type { GameEvent, GameEventKind } from '../core/Events';
import type { PlayerId } from '../core/types';
import type { GameState } from '../state/GameState';
import type { StateStore } from '../state/StateStore';

export type PanelId =
  | 'hud'
  | 'inventory'
  | 'gear'
  | 'crafting'
  | 'skills'
  | 'map'
  | 'build'
  | 'quests'
  | 'dialogue'
  | 'museum'
  | 'market'
  | 'settings'
  | 'trade'
  | 'chat'
  | 'lobby'
  | 'pause'
  | 'feats'
  | 'debug';

export interface UiCtx {
  readonly store: StateStore;
  readonly bus: EventBus;
  /** Enqueue a command. The only way a panel mutates the game. */
  readonly dispatch: (cmd: Command) => void;
  readonly me: () => PlayerId;
  readonly open: (id: PanelId, args?: unknown) => void;
  readonly close: (id?: PanelId) => void;
  readonly isOpen: (id: PanelId) => boolean;
  /** Translate. A stub that returns the key until an i18n table exists, so
   *  panels can be written against the real call from the start. */
  readonly t: (key: string, params?: Record<string, unknown>) => string;
  /** Announce to screen readers via the #a11y-live region. */
  readonly announce: (message: string) => void;
}

interface Binding<T = unknown> {
  select: (s: GameState) => T;
  apply: (value: T) => void;
  equal: (a: T, b: T) => boolean;
  last: T | undefined;
  primed: boolean;
}

/** Shallow array comparison, the common case for list-backed panels. */
export function arrayEqual<T>(a: readonly T[], b: readonly T[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export abstract class Panel {
  abstract readonly id: PanelId;
  /** Modal panels trap focus and, in single-player, pause the simulation. */
  readonly modal: boolean = false;
  /** Rendered once and kept, rather than rebuilt per open — panels hold scroll
   *  position and input focus that a rebuild would discard. */
  protected root: HTMLElement | null = null;
  private bindings: Binding[] = [];
  private unsubs: (() => void)[] = [];
  private _visible = false;

  constructor(protected readonly ui: UiCtx) {}

  /** Build the DOM subtree. Called once, lazily, on first open. */
  protected abstract build(): HTMLElement;

  /** Declare reactive bindings and event subscriptions. Called after `build`. */
  protected bindings_?(): void;

  onOpen?(args?: unknown): void;
  onClose?(): void;

  // -------------------------------------------------------------------------
  // Reactivity
  // -------------------------------------------------------------------------

  /**
   * Bind a selector to a DOM update.
   *
   * `apply` runs only when the selected value actually changes, so a panel can
   * declare a dozen bindings and still do no work on a tick that did not touch
   * its data. Comparison defaults to `Object.is`; pass `arrayEqual` for lists.
   */
  protected bind<T>(
    select: (s: GameState) => T,
    apply: (value: T) => void,
    equal: (a: T, b: T) => boolean = Object.is,
  ): void {
    this.bindings.push({
      select: select as (s: GameState) => unknown,
      apply: apply as (v: unknown) => void,
      equal: equal as (a: unknown, b: unknown) => boolean,
      last: undefined,
      primed: false,
    });
  }

  /** Subscribe to a game event for the panel's lifetime. */
  protected on<K extends GameEventKind>(kind: K, fn: (ev: Extract<GameEvent, { e: K }>) => void): void {
    this.unsubs.push(this.ui.bus.on(kind, fn));
  }

  protected dispatch(cmd: Command): void {
    this.ui.dispatch(cmd);
  }

  /**
   * Re-evaluate bindings. Called once per animation frame by UiRoot, and only
   * when the store version changed.
   *
   * Hidden panels are skipped: with a dozen panels registered and at most three
   * open, skipping is the difference between a few dozen selector evaluations
   * per frame and a few hundred.
   */
  refresh(state: GameState): void {
    if (!this._visible) return;
    for (const b of this.bindings) {
      const next = b.select(state);
      if (b.primed && b.equal(b.last as never, next)) continue;
      b.last = next;
      b.primed = true;
      try {
        b.apply(next);
      } catch (err) {
        // A broken tooltip must not take down the frame.
        console.error(`Panel '${this.id}' binding threw:`, err);
      }
    }
  }

  /** Force every binding to re-apply on the next refresh. Used after reopening
   *  with different arguments, where the selected values may be unchanged but
   *  the rendered content must not be. */
  invalidate(): void {
    for (const b of this.bindings) b.primed = false;
  }

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------

  /** Build on first call; returns the cached root thereafter. */
  mount(): HTMLElement {
    if (this.root === null) {
      this.root = this.build();
      this.root.classList.add('panel', `panel-${this.id}`);
      if (this.modal) {
        this.root.setAttribute('role', 'dialog');
        this.root.setAttribute('aria-modal', 'true');
      }
      this.bindings_?.();
    }
    return this.root;
  }

  show(args?: unknown): void {
    const root = this.mount();
    this._visible = true;
    root.classList.remove('is-hidden');
    root.removeAttribute('aria-hidden');
    this.invalidate();
    this.onOpen?.(args);
    this.refresh(this.ui.store.state);
  }

  hide(): void {
    this._visible = false;
    this.onClose?.();
    if (this.root !== null) {
      this.root.classList.add('is-hidden');
      this.root.setAttribute('aria-hidden', 'true');
    }
  }

  get visible(): boolean {
    return this._visible;
  }

  destroy(): void {
    for (const off of this.unsubs) off();
    this.unsubs = [];
    this.bindings = [];
    this.root?.remove();
    this.root = null;
    this._visible = false;
  }
}
