/**
 * Player settings: localStorage-backed, synchronous, schema-validated.
 *
 * localStorage rather than IndexedDB here, deliberately opposite to world saves.
 * These are a dozen small values that must be readable *before* the first frame —
 * volume, zoom and the accessibility flags all need to be applied while the boot
 * scene is still constructing itself — and an async read would mean either a
 * flash of the wrong settings or a boot that waits on a database.
 *
 * The load path is total: it returns a complete, valid `Settings` for every
 * possible contents of the key, including absent, truncated, hand-edited and
 * hostile. The reason is proportionality. A corrupt world save is worth a loud
 * error and a recovery flow; a corrupt settings blob is worth silently falling
 * back to a default, and it must never be worth blocking boot. Crucially,
 * validation is per-key: one bad value resets that value, not the player's entire
 * configuration — losing every keybind because a volume slider wrote a NaN is a
 * failure a player would rightly find unacceptable.
 */

export type ColorblindMode = 'none' | 'protanopia' | 'deuteranopia' | 'tritanopia';

export interface Settings {
  masterVolume: number;
  musicVolume: number;
  sfxVolume: number;
  zoom: number;
  showFps: boolean;
  showDamageNumbers: boolean;
  /** Hides non-essential particles and effects. */
  reduceClutter: boolean;
  /** Disables screen shake, particles and transitions. */
  reducedMotion: boolean;
  screenShake: boolean;
  colorblindMode: ColorblindMode;
  autosave: boolean;
  playerName: string;
  avatar: number;
  keybinds: Record<string, string>;
}

export const SETTINGS_KEY = 'forger2:settings';

/** Zoom bounds. Below 1 the 16px tiles are unreadable; above 3 nothing fits. */
export const MIN_ZOOM = 1;
export const MAX_ZOOM = 3;
/** Avatar sprite variants shipped in the atlas. */
export const AVATAR_COUNT = 6;
/** Long enough for any real name, short enough not to break a nameplate. */
export const MAX_NAME_LENGTH = 24;

const COLORBLIND_MODES: readonly ColorblindMode[] = ['none', 'protanopia', 'deuteranopia', 'tritanopia'];

/**
 * Default bindings.
 *
 * WASD plus a full second row of verbs, and the hotbar on 1-8 to match the eight
 * hotbar slots. Arrow keys are not listed as defaults because they are handled as
 * permanent aliases for movement in the input layer — a player who rebinds
 * movement should not also lose the arrows.
 */
export const DEFAULT_KEYBINDS: Record<string, string> = {
  moveUp: 'W',
  moveDown: 'S',
  moveLeft: 'A',
  moveRight: 'D',
  interact: 'E',
  attack: 'SPACE',
  dash: 'SHIFT',
  inventory: 'I',
  crafting: 'C',
  skillTree: 'K',
  map: 'M',
  quests: 'J',
  museum: 'U',
  chat: 'T',
  pause: 'ESC',
  hotbar1: '1',
  hotbar2: '2',
  hotbar3: '3',
  hotbar4: '4',
  hotbar5: '5',
  hotbar6: '6',
  hotbar7: '7',
  hotbar8: '8',
};

/**
 * `prefers-reduced-motion` decides the default.
 *
 * Accessibility is a stated hard requirement for this project, and a preference
 * the player has already expressed at the OS level should be honoured on first
 * launch rather than buried in a menu they have to find after the first screen
 * shake has already happened.
 */
function prefersReducedMotion(): boolean {
  if (typeof matchMedia !== 'function') return false;
  try {
    return matchMedia('(prefers-reduced-motion: reduce)').matches === true;
  } catch {
    return false;
  }
}

export const DEFAULT_SETTINGS: Settings = {
  masterVolume: 0.8,
  musicVolume: 0.5,
  sfxVolume: 0.7,
  zoom: 2,
  showFps: false,
  showDamageNumbers: true,
  reduceClutter: false,
  reducedMotion: prefersReducedMotion(),
  screenShake: !prefersReducedMotion(),
  colorblindMode: 'none',
  autosave: true,
  playerName: 'Player',
  avatar: 0,
  keybinds: { ...DEFAULT_KEYBINDS },
};

/** A fresh, independent copy. Callers mutate what they are given. */
export function defaultSettings(): Settings {
  return { ...DEFAULT_SETTINGS, keybinds: { ...DEFAULT_KEYBINDS } };
}

// ---------------------------------------------------------------------------
// Storage plumbing
// ---------------------------------------------------------------------------

/** Process-wide fallback, used when localStorage is absent or throws. */
let fallbackStorage: Storage | null = null;

export function memoryStorage(): Storage {
  const map = new Map<string, string>();
  const impl = {
    get length(): number {
      return map.size;
    },
    clear(): void {
      map.clear();
    },
    getItem(key: string): string | null {
      const v = map.get(key);
      return v === undefined ? null : v;
    },
    key(i: number): string | null {
      return [...map.keys()][i] ?? null;
    },
    removeItem(key: string): void {
      map.delete(key);
    },
    setItem(key: string, value: string): void {
      map.set(key, String(value));
    },
  };
  // `Storage` carries an index signature this literal cannot express without
  // `any`; the seven real members above are the whole contract in practice.
  return impl as Storage;
}

/**
 * Resolve the backing store.
 *
 * Reading `localStorage` can throw outright — Safari with cookies blocked, some
 * embedded WebViews — so even the availability probe is guarded, and the result
 * is a memory store so that settings still work for the rest of the session.
 */
function resolveStorage(explicit?: Storage): Storage {
  if (explicit !== undefined) return explicit;
  try {
    if (typeof localStorage !== 'undefined' && localStorage !== null) return localStorage;
  } catch {
    /* fall through to memory */
  }
  if (fallbackStorage === null) fallbackStorage = memoryStorage();
  return fallbackStorage;
}

// ---------------------------------------------------------------------------
// Per-field validation
// ---------------------------------------------------------------------------

const clamp = (n: number, lo: number, hi: number): number => (n < lo ? lo : n > hi ? hi : n);

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Finite numbers only: a NaN volume silences the game and survives JSON as null. */
function num(raw: unknown, fallback: number, lo: number, hi: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return clamp(raw, lo, hi);
}

function bool(raw: unknown, fallback: boolean): boolean {
  return typeof raw === 'boolean' ? raw : fallback;
}

function str(raw: unknown, fallback: string, maxLength: number): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  return trimmed === '' ? fallback : trimmed.slice(0, maxLength);
}

/**
 * Merge stored bindings over the defaults.
 *
 * Only known actions survive, and only string values: a stored map from an older
 * build that binds an action this build no longer has would otherwise accumulate
 * dead entries forever, and a non-string value would reach the input layer as an
 * unmatchable key and silently disable that action.
 */
function keybinds(raw: unknown): Record<string, string> {
  const out: Record<string, string> = { ...DEFAULT_KEYBINDS };
  if (!isRecord(raw)) return out;
  for (const action of Object.keys(DEFAULT_KEYBINDS)) {
    const v = raw[action];
    if (typeof v === 'string' && v.trim() !== '') out[action] = v.trim().toUpperCase();
  }
  return out;
}

function colorblind(raw: unknown): ColorblindMode {
  return COLORBLIND_MODES.includes(raw as ColorblindMode)
    ? (raw as ColorblindMode)
    : DEFAULT_SETTINGS.colorblindMode;
}

/** Validate an arbitrary object into a complete `Settings`. Never throws. */
export function coerceSettings(raw: unknown): Settings {
  const d = defaultSettings();
  if (!isRecord(raw)) return d;
  return {
    masterVolume: num(raw['masterVolume'], d.masterVolume, 0, 1),
    musicVolume: num(raw['musicVolume'], d.musicVolume, 0, 1),
    sfxVolume: num(raw['sfxVolume'], d.sfxVolume, 0, 1),
    zoom: num(raw['zoom'], d.zoom, MIN_ZOOM, MAX_ZOOM),
    showFps: bool(raw['showFps'], d.showFps),
    showDamageNumbers: bool(raw['showDamageNumbers'], d.showDamageNumbers),
    reduceClutter: bool(raw['reduceClutter'], d.reduceClutter),
    reducedMotion: bool(raw['reducedMotion'], d.reducedMotion),
    screenShake: bool(raw['screenShake'], d.screenShake),
    colorblindMode: colorblind(raw['colorblindMode']),
    autosave: bool(raw['autosave'], d.autosave),
    playerName: str(raw['playerName'], d.playerName, MAX_NAME_LENGTH),
    avatar: Math.floor(num(raw['avatar'], d.avatar, 0, AVATAR_COUNT - 1)),
    keybinds: keybinds(raw['keybinds']),
  };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function loadSettings(storage?: Storage): Settings {
  const store = resolveStorage(storage);
  let text: string | null;
  try {
    text = store.getItem(SETTINGS_KEY);
  } catch {
    return defaultSettings();
  }
  if (text === null || text === '') return defaultSettings();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Malformed JSON is not worth reporting to the player; there is nothing they
    // can do about it and the defaults are a perfectly good outcome.
    console.warn('[persist] settings were unreadable and have been reset to defaults');
    return defaultSettings();
  }
  return coerceSettings(parsed);
}

export function saveSettings(s: Settings, storage?: Storage): void {
  const store = resolveStorage(storage);
  try {
    // Coerce on the way out too. A caller holding a `Settings` built by hand or
    // mutated by a slider with a bad step is otherwise able to persist a value
    // that the next load would silently discard.
    store.setItem(SETTINGS_KEY, JSON.stringify(coerceSettings(s)));
  } catch (e) {
    // A full or disabled localStorage must not break the settings screen.
    console.warn(`[persist] could not save settings: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** Apply a partial change and persist the result. Returns the new settings. */
export function patchSettings(p: Partial<Settings>, storage?: Storage): Settings {
  const store = resolveStorage(storage);
  const current = loadSettings(store);
  const merged = coerceSettings({
    ...current,
    ...p,
    // Keybinds merge rather than replace, so a UI that submits one rebind does
    // not have to round-trip the whole map to avoid clearing the others.
    keybinds: { ...current.keybinds, ...(p.keybinds ?? {}) },
  });
  saveSettings(merged, store);
  return merged;
}

/** Remove the stored settings. Used by the "reset to defaults" button. */
export function clearSettings(storage?: Storage): void {
  const store = resolveStorage(storage);
  try {
    store.removeItem(SETTINGS_KEY);
  } catch {
    /* nothing useful to do */
  }
}
