/**
 * Minimal DOM construction helpers. FROZEN after Wave 0.
 *
 * The UI is a DOM overlay rather than Phaser-rendered, for four reasons in
 * priority order:
 *
 *  1. Accessibility is a hard requirement, and there is no honest path to an
 *     accessible canvas UI. Colourblind palettes are CSS custom properties,
 *     reduced motion is a media query, and focus order, tab handling and ARIA
 *     are free.
 *  2. The panels are text-heavy. A 64-node skill tree is a CSS grid with
 *     drawn connectors; in canvas it is manual layout maths, hit areas, scroll
 *     masks and a bespoke text-wrapping engine.
 *  3. DOM panels are independently developable and testable in jsdom, which is
 *     what allows twelve panels to be written concurrently.
 *  4. Text input — chat, riddle answers, player names, room codes — is native.
 *
 * No framework: with at most a few panels open, a coarse once-per-frame
 * selector re-evaluation is cheaper than maintaining a dependency graph, and
 * far less code to get wrong.
 */

export type Attrs = {
  class?: string;
  id?: string;
  text?: string;
  html?: string;
  /** Sets `data-tip`, which the global tooltip singleton reads. */
  tip?: string;
  disabled?: boolean;
  style?: Partial<CSSStyleDeclaration>;
  /** Everything else: attributes, `data-*`, `aria-*`, and `on*` handlers. */
  [key: string]: unknown;
};

export type Child = Node | string | number | null | undefined | false;

/**
 * Create an element.
 *
 * `on<Event>` keys become listeners, `data-`/`aria-` keys become attributes, and
 * everything else is set as an attribute. Booleans follow HTML semantics: false
 * removes the attribute rather than setting the string "false", which is the
 * classic source of a permanently-disabled button.
 */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Attrs | null,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (attrs !== null && attrs !== undefined) {
    for (const [key, value] of Object.entries(attrs)) {
      if (value === undefined || value === null) continue;
      if (key === 'class') el.className = String(value);
      else if (key === 'text') el.textContent = String(value);
      else if (key === 'html') el.innerHTML = String(value);
      else if (key === 'tip') el.setAttribute('data-tip', String(value));
      else if (key === 'style' && typeof value === 'object') {
        Object.assign(el.style, value);
      } else if (key.startsWith('on') && typeof value === 'function') {
        el.addEventListener(key.slice(2).toLowerCase(), value as EventListener);
      } else if (typeof value === 'boolean') {
        if (value) el.setAttribute(key, '');
        else el.removeAttribute(key);
      } else {
        el.setAttribute(key, String(value));
      }
    }
  }
  append(el, children);
  return el;
}

export function append(parent: Node, children: readonly Child[]): void {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    parent.appendChild(typeof child === 'object' ? child : document.createTextNode(String(child)));
  }
}

/** Replace all children in one operation. */
export function replace(parent: Element, ...children: Child[]): void {
  parent.textContent = '';
  append(parent, children);
}

export const clear = (el: Element): void => {
  el.textContent = '';
};

// ---------------------------------------------------------------------------
// Small helpers the panels all need
// ---------------------------------------------------------------------------

export function div(cls: string, ...children: Child[]): HTMLDivElement {
  return h('div', { class: cls }, ...children);
}

export function span(cls: string, text: string | number): HTMLSpanElement {
  return h('span', { class: cls, text: String(text) });
}

export interface ButtonOpts extends Attrs {
  label: string;
  onClick: () => void;
  /** Rendered as `aria-disabled` plus a class, not the `disabled` attribute, so
   *  a disabled control stays focusable and can still show its tooltip
   *  explaining WHY it is unavailable. */
  disabled?: boolean;
}

export function button(opts: ButtonOpts): HTMLButtonElement {
  const { label, onClick, disabled, class: cls, ...rest } = opts;
  return h('button', {
    class: `btn${disabled === true ? ' is-disabled' : ''}${cls === undefined ? '' : ` ${cls}`}`,
    type: 'button',
    text: label,
    'aria-disabled': disabled === true ? 'true' : 'false',
    onclick: () => {
      if (disabled !== true) onClick();
    },
    ...rest,
  });
}

/** An icon backed by an atlas frame, positioned by CSS custom properties so the
 *  same spritesheet serves the canvas and the DOM without a second copy. */
export function icon(sprite: string, size = 32): HTMLElement {
  return h('i', {
    class: 'icon',
    'data-sprite': sprite,
    role: 'img',
    'aria-label': sprite,
    style: { width: `${size}px`, height: `${size}px` },
  });
}

/** A labelled progress bar. Used for health, energy, XP and craft progress. */
export function bar(cls: string, frac: number, label?: string): HTMLElement {
  const pct = Math.max(0, Math.min(1, frac)) * 100;
  return h(
    'div',
    {
      class: `bar ${cls}`,
      role: 'progressbar',
      'aria-valuemin': '0',
      'aria-valuemax': '100',
      'aria-valuenow': String(Math.round(pct)),
      'aria-label': label ?? cls,
    },
    h('div', { class: 'bar-fill', style: { width: `${pct}%` } }),
    label === undefined ? null : span('bar-label', label),
  );
}

/** Focusable elements inside a container, for modal focus trapping. */
export function focusables(root: Element): HTMLElement[] {
  return [
    ...root.querySelectorAll<HTMLElement>(
      'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])',
    ),
  ].filter((el) => el.offsetParent !== null || el === document.activeElement);
}

/** Thousands separators for coin and resource counts. */
export function fmt(n: number): string {
  if (!Number.isFinite(n)) return '—';
  if (Math.abs(n) >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (Math.abs(n) >= 10_000) return `${(n / 1000).toFixed(1)}k`;
  return Math.round(n).toLocaleString('en-US');
}

/** Ticks to a short human duration, for buff timers and cooldowns. */
export function fmtTicks(ticks: number, ticksPerSecond = 20): string {
  const s = Math.max(0, Math.ceil(ticks / ticksPerSecond));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${s % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}
