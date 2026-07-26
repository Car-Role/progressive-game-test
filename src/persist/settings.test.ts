import { describe, expect, it, vi } from 'vitest';
import type { Settings } from './settings';
import {
  AVATAR_COUNT,
  DEFAULT_KEYBINDS,
  DEFAULT_SETTINGS,
  MAX_NAME_LENGTH,
  MAX_ZOOM,
  MIN_ZOOM,
  SETTINGS_KEY,
  clearSettings,
  defaultSettings,
  loadSettings,
  memoryStorage,
  patchSettings,
  saveSettings,
} from './settings';

/** Put an arbitrary payload under the settings key. */
function seed(raw: unknown): Storage {
  const s = memoryStorage();
  s.setItem(SETTINGS_KEY, typeof raw === 'string' ? raw : JSON.stringify(raw));
  return s;
}

const quiet = (): void => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
};

describe('defaults', () => {
  it('returns the defaults for an empty storage', () => {
    expect(loadSettings(memoryStorage())).toEqual(DEFAULT_SETTINGS);
  });

  it('returns an independent copy each time', () => {
    const a = defaultSettings();
    a.keybinds['moveUp'] = 'Z';
    a.masterVolume = 0;
    expect(DEFAULT_KEYBINDS['moveUp']).toBe('W');
    expect(defaultSettings().masterVolume).toBe(DEFAULT_SETTINGS.masterVolume);
  });

  it('defaults reducedMotion to false when matchMedia is unavailable', () => {
    // The node test environment has no matchMedia; the OS-preference probe must
    // degrade to "no preference expressed" rather than throwing at module load.
    expect(typeof matchMedia).toBe('undefined');
    expect(DEFAULT_SETTINGS.reducedMotion).toBe(false);
    expect(DEFAULT_SETTINGS.screenShake).toBe(true);
  });

  it('ships a keybind for every documented action', () => {
    for (const action of [
      'moveUp', 'moveDown', 'moveLeft', 'moveRight',
      'interact', 'attack', 'dash',
      'inventory', 'crafting', 'skillTree', 'map', 'quests', 'museum', 'chat', 'pause',
      'hotbar1', 'hotbar2', 'hotbar3', 'hotbar4', 'hotbar5', 'hotbar6', 'hotbar7', 'hotbar8',
    ]) {
      expect(DEFAULT_KEYBINDS[action]).toBeTypeOf('string');
    }
  });
});

describe('round-trip', () => {
  it('saves and reloads every field', () => {
    const storage = memoryStorage();
    const wanted: Settings = {
      masterVolume: 0.25,
      musicVolume: 0,
      sfxVolume: 1,
      zoom: 3,
      showFps: true,
      showDamageNumbers: false,
      reduceClutter: true,
      reducedMotion: true,
      screenShake: false,
      colorblindMode: 'deuteranopia',
      autosave: false,
      playerName: 'Carl',
      avatar: 4,
      keybinds: { ...DEFAULT_KEYBINDS, moveUp: 'K' },
    };
    saveSettings(wanted, storage);
    expect(loadSettings(storage)).toEqual(wanted);
  });

  it('clearSettings restores the defaults', () => {
    const storage = memoryStorage();
    saveSettings({ ...defaultSettings(), showFps: true }, storage);
    clearSettings(storage);
    expect(loadSettings(storage)).toEqual(DEFAULT_SETTINGS);
  });
});

describe('total loading', () => {
  it('returns defaults for malformed JSON without throwing', () => {
    quiet();
    const storage = seed('{"masterVolume":');
    expect(() => loadSettings(storage)).not.toThrow();
    expect(loadSettings(storage)).toEqual(DEFAULT_SETTINGS);
  });

  it('returns defaults for a non-object payload', () => {
    for (const junk of ['42', '"x"', 'null', '[]']) {
      expect(loadSettings(seed(junk))).toEqual(DEFAULT_SETTINGS);
    }
  });

  it('returns defaults for an empty string', () => {
    expect(loadSettings(seed(''))).toEqual(DEFAULT_SETTINGS);
  });

  it('returns defaults when the storage itself throws', () => {
    const hostile = {
      ...memoryStorage(),
      getItem: (): string => {
        throw new Error('access denied');
      },
    } as unknown as Storage;
    expect(loadSettings(hostile)).toEqual(DEFAULT_SETTINGS);
  });

  it('defaults only the wrong-typed key and preserves the rest', () => {
    const storage = seed({
      masterVolume: 'loud',
      musicVolume: 0.1,
      showFps: true,
      playerName: 'Zoe',
      colorblindMode: 'tritanopia',
      keybinds: { moveUp: 'Q' },
    });
    const s = loadSettings(storage);
    expect(s.masterVolume).toBe(DEFAULT_SETTINGS.masterVolume);
    expect(s.musicVolume).toBe(0.1);
    expect(s.showFps).toBe(true);
    expect(s.playerName).toBe('Zoe');
    expect(s.colorblindMode).toBe('tritanopia');
    expect(s.keybinds['moveUp']).toBe('Q');
    expect(s.keybinds['attack']).toBe(DEFAULT_KEYBINDS['attack']);
  });

  it('ignores unknown keys', () => {
    const s = loadSettings(seed({ showFps: true, cheatMode: true, nested: { a: 1 } }));
    expect(s.showFps).toBe(true);
    expect(Object.keys(s).sort()).toEqual(Object.keys(DEFAULT_SETTINGS).sort());
  });

  it('clamps volumes into 0..1', () => {
    const s = loadSettings(seed({ masterVolume: 4, musicVolume: -2, sfxVolume: 0.5 }));
    expect(s.masterVolume).toBe(1);
    expect(s.musicVolume).toBe(0);
    expect(s.sfxVolume).toBe(0.5);
  });

  it('rejects a non-finite volume rather than clamping it', () => {
    // NaN is the dangerous case: it clamps to itself and would silence audio.
    const s = loadSettings(seed({ masterVolume: null, sfxVolume: 'NaN' }));
    expect(s.masterVolume).toBe(DEFAULT_SETTINGS.masterVolume);
    expect(s.sfxVolume).toBe(DEFAULT_SETTINGS.sfxVolume);
  });

  it('clamps zoom into its supported range', () => {
    expect(loadSettings(seed({ zoom: 99 })).zoom).toBe(MAX_ZOOM);
    expect(loadSettings(seed({ zoom: 0.01 })).zoom).toBe(MIN_ZOOM);
    expect(loadSettings(seed({ zoom: 'big' })).zoom).toBe(DEFAULT_SETTINGS.zoom);
  });

  it('clamps and floors the avatar index', () => {
    expect(loadSettings(seed({ avatar: 99 })).avatar).toBe(AVATAR_COUNT - 1);
    expect(loadSettings(seed({ avatar: -3 })).avatar).toBe(0);
    expect(loadSettings(seed({ avatar: 2.7 })).avatar).toBe(2);
  });

  it('trims and length-caps the player name, and rejects an empty one', () => {
    expect(loadSettings(seed({ playerName: '  Carl  ' })).playerName).toBe('Carl');
    expect(loadSettings(seed({ playerName: '   ' })).playerName).toBe(DEFAULT_SETTINGS.playerName);
    expect(loadSettings(seed({ playerName: 'x'.repeat(200) })).playerName).toHaveLength(MAX_NAME_LENGTH);
  });

  it('falls back for an unknown colorblind mode', () => {
    expect(loadSettings(seed({ colorblindMode: 'sepia' })).colorblindMode).toBe('none');
    expect(loadSettings(seed({ colorblindMode: 'protanopia' })).colorblindMode).toBe('protanopia');
  });

  it('honours a stored reducedMotion of true', () => {
    expect(loadSettings(seed({ reducedMotion: true })).reducedMotion).toBe(true);
  });
});

describe('keybinds', () => {
  it('merges a partial map over the defaults', () => {
    const s = loadSettings(seed({ keybinds: { attack: 'F', dash: 'CTRL' } }));
    expect(s.keybinds['attack']).toBe('F');
    expect(s.keybinds['dash']).toBe('CTRL');
    expect(Object.keys(s.keybinds).sort()).toEqual(Object.keys(DEFAULT_KEYBINDS).sort());
  });

  it('drops actions this build does not know about', () => {
    const s = loadSettings(seed({ keybinds: { moveUp: 'Q', fly: 'F' } }));
    expect(s.keybinds['fly']).toBeUndefined();
  });

  it('defaults a non-string or blank binding', () => {
    const s = loadSettings(seed({ keybinds: { moveUp: 7, moveDown: '  ' } }));
    expect(s.keybinds['moveUp']).toBe(DEFAULT_KEYBINDS['moveUp']);
    expect(s.keybinds['moveDown']).toBe(DEFAULT_KEYBINDS['moveDown']);
  });

  it('normalizes bindings to upper case so comparisons are case-insensitive', () => {
    expect(loadSettings(seed({ keybinds: { interact: 'q' } })).keybinds['interact']).toBe('Q');
  });

  it('survives a save/load round-trip', () => {
    const storage = memoryStorage();
    const s = defaultSettings();
    s.keybinds['crafting'] = 'X';
    saveSettings(s, storage);
    expect(loadSettings(storage).keybinds).toEqual(s.keybinds);
  });

  it('is not shared with the frozen default map', () => {
    const a = loadSettings(memoryStorage());
    a.keybinds['map'] = 'ZZ';
    expect(loadSettings(memoryStorage()).keybinds['map']).toBe(DEFAULT_KEYBINDS['map']);
  });
});

describe('patchSettings', () => {
  it('merges into the stored settings and persists the result', () => {
    const storage = memoryStorage();
    saveSettings({ ...defaultSettings(), playerName: 'Carl', showFps: true }, storage);
    const after = patchSettings({ masterVolume: 0.1 }, storage);
    expect(after.masterVolume).toBe(0.1);
    expect(after.playerName).toBe('Carl');
    expect(after.showFps).toBe(true);
    expect(loadSettings(storage)).toEqual(after);
  });

  it('merges keybinds rather than replacing the whole map', () => {
    const storage = memoryStorage();
    patchSettings({ keybinds: { dash: 'Z' } }, storage);
    const s = patchSettings({ keybinds: { attack: 'V' } }, storage);
    expect(s.keybinds['dash']).toBe('Z');
    expect(s.keybinds['attack']).toBe('V');
    expect(s.keybinds['moveUp']).toBe(DEFAULT_KEYBINDS['moveUp']);
  });

  it('validates the patch: an out-of-range value is clamped before it is stored', () => {
    const storage = memoryStorage();
    const s = patchSettings({ zoom: 100, sfxVolume: -1 }, storage);
    expect(s.zoom).toBe(MAX_ZOOM);
    expect(s.sfxVolume).toBe(0);
    expect(loadSettings(storage).zoom).toBe(MAX_ZOOM);
  });
});

describe('saveSettings', () => {
  it('coerces on the way out, so a bad in-memory value cannot be persisted', () => {
    const storage = memoryStorage();
    saveSettings({ ...defaultSettings(), masterVolume: 12, zoom: Number.NaN }, storage);
    const raw = JSON.parse(storage.getItem(SETTINGS_KEY) ?? '{}') as Record<string, unknown>;
    expect(raw['masterVolume']).toBe(1);
    expect(raw['zoom']).toBe(DEFAULT_SETTINGS.zoom);
  });

  it('warns instead of throwing when storage rejects the write', () => {
    quiet();
    const full = {
      ...memoryStorage(),
      setItem: (): void => {
        throw new Error('QuotaExceededError');
      },
    } as unknown as Storage;
    expect(() => saveSettings(defaultSettings(), full)).not.toThrow();
  });
});

describe('memoryStorage', () => {
  it('implements the Storage surface used by the settings layer', () => {
    const s = memoryStorage();
    expect(s.length).toBe(0);
    s.setItem('a', '1');
    s.setItem('b', '2');
    expect(s.length).toBe(2);
    expect(s.getItem('a')).toBe('1');
    expect(s.key(1)).toBe('b');
    expect(s.key(9)).toBeNull();
    expect(s.getItem('missing')).toBeNull();
    s.removeItem('a');
    expect(s.getItem('a')).toBeNull();
    s.clear();
    expect(s.length).toBe(0);
  });
});
