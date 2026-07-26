/**
 * Panel registry, modal stack and the input-capture gate. FROZEN after Wave 0.
 *
 * INTEGRATOR-OWNED for registration: panel agents export their class, and the
 * integrator wires it here. No panel agent edits this file.
 */

import type { Panel, PanelId, UiCtx } from './Panel';
import type { GameState } from '../state/GameState';

export class UiRoot {
  private readonly panels = new Map<PanelId, Panel>();
  /** Modal stack, innermost last. Non-modal panels are not stacked. */
  private readonly stack: Panel[] = [];
  private lastVersion = -1;
  private frame = 0;
  /** Element that had focus before the current modal opened. */
  private restoreFocusTo: HTMLElement | null = null;

  constructor(
    private readonly container: HTMLElement,
    private readonly ctx: UiCtx,
  ) {
    // Focus trapping and Escape live at the root, not per panel, so behaviour
    // is identical across all twelve panels and cannot drift.
    this.container.addEventListener('keydown', this.onKeyDown, true);
  }

  register(panel: Panel): this {
    if (this.panels.has(panel.id)) throw new Error(`Duplicate panel id: ${panel.id}`);
    this.panels.set(panel.id, panel);
    const root = panel.mount();
    root.classList.add('is-hidden');
    root.setAttribute('aria-hidden', 'true');
    this.container.appendChild(root);
    return this;
  }

  get(id: PanelId): Panel | undefined {
    return this.panels.get(id);
  }

  open(id: PanelId, args?: unknown): void {
    const panel = this.panels.get(id);
    if (panel === undefined || panel.visible) return;
    if (panel.modal) {
      if (this.stack.length === 0) this.restoreFocusTo = document.activeElement as HTMLElement | null;
      this.stack.push(panel);
      // Blur the canvas so keystrokes cannot reach the world behind a modal.
      (document.activeElement as HTMLElement | null)?.blur();
    }
    panel.show(args);
    if (panel.modal) this.focusFirst(panel);
    this.syncCapture();
  }

  /** Close a specific panel, or the top modal if none is named. */
  close(id?: PanelId): void {
    const panel = id === undefined ? this.stack[this.stack.length - 1] : this.panels.get(id);
    if (panel === undefined || !panel.visible) return;
    panel.hide();
    const at = this.stack.indexOf(panel);
    if (at >= 0) this.stack.splice(at, 1);
    if (this.stack.length === 0 && this.restoreFocusTo !== null) {
      // Returning focus to where it was is what makes keyboard navigation
      // usable; without it, closing a modal drops focus to <body>.
      this.restoreFocusTo.focus?.();
      this.restoreFocusTo = null;
    } else {
      const next = this.stack[this.stack.length - 1];
      if (next !== undefined) this.focusFirst(next);
    }
    this.syncCapture();
  }

  toggle(id: PanelId, args?: unknown): void {
    const panel = this.panels.get(id);
    if (panel === undefined) return;
    if (panel.visible) this.close(id);
    else this.open(id, args);
  }

  closeAll(): void {
    for (const p of this.panels.values()) {
      if (p.visible) p.hide();
    }
    this.stack.length = 0;
    this.syncCapture();
  }

  isOpen(id: PanelId): boolean {
    return this.panels.get(id)?.visible === true;
  }

  /**
   * True when world input must be suppressed: a modal is open, or a text field
   * has focus.
   *
   * `InputSystem.update` gates on this as its first statement. One gate in one
   * place is why a keystroke can never leak into the world from behind a modal —
   * a bug class that otherwise recurs per panel.
   */
  get inputCaptured(): boolean {
    if (this.stack.length > 0) return true;
    const el = document.activeElement;
    if (el === null) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.getAttribute('contenteditable') === 'true';
  }

  private syncCapture(): void {
    this.ctx.store.patchRuntime({ inputCaptured: this.inputCaptured }, 'ui:capture');
    this.container.classList.toggle('has-modal', this.stack.length > 0);
  }

  /**
   * Re-evaluate visible panels' bindings, at most once per frame and only when
   * state actually changed.
   *
   * Driven from the Phaser render loop rather than its own rAF so UI updates
   * land in the same frame as the world they describe.
   */
  tick(state: GameState): void {
    const version = this.ctx.store.version;
    if (version === this.lastVersion) return;
    this.lastVersion = version;
    this.frame++;
    for (const panel of this.panels.values()) {
      if (panel.visible) panel.refresh(state);
    }
  }

  /** Frames rendered. Read by the debug overlay. */
  get frameCount(): number {
    return this.frame;
  }

  private focusFirst(panel: Panel): void {
    const root = panel.mount();
    const first = root.querySelector<HTMLElement>(
      '[autofocus], input, button, select, textarea, [tabindex]:not([tabindex="-1"])',
    );
    first?.focus();
  }

  private readonly onKeyDown = (ev: KeyboardEvent): void => {
    const top = this.stack[this.stack.length - 1];
    if (top === undefined) return;

    if (ev.key === 'Escape') {
      ev.preventDefault();
      this.close(top.id);
      return;
    }

    if (ev.key !== 'Tab') return;
    // Cycle focus within the top modal only.
    const items = [
      ...top.mount().querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])',
      ),
    ];
    if (items.length === 0) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (first === undefined || last === undefined) return;
    if (ev.shiftKey && document.activeElement === first) {
      ev.preventDefault();
      last.focus();
    } else if (!ev.shiftKey && document.activeElement === last) {
      ev.preventDefault();
      first.focus();
    }
  };

  destroy(): void {
    this.container.removeEventListener('keydown', this.onKeyDown, true);
    for (const p of this.panels.values()) p.destroy();
    this.panels.clear();
    this.stack.length = 0;
  }
}
