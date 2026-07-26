import { describe, it, expect } from 'vitest';
import {
  ROOM_CODE_ALPHABET,
  ROOM_CODE_LENGTH,
  generateRoomCode,
  isValidRoomCode,
  normalizeRoomCode,
  seedFromRoomCode,
} from './RoomCode';
import { Rng } from '../core/Rng';

const AMBIGUOUS = ['0', 'O', '1', 'I', 'L', '2', 'Z', '5', 'S', '8', 'B'];

describe('ROOM_CODE_ALPHABET', () => {
  it('contains no visually ambiguous characters', () => {
    for (const ch of AMBIGUOUS) expect(ROOM_CODE_ALPHABET).not.toContain(ch);
  });

  it('has no duplicates and is uppercase alphanumeric', () => {
    expect(new Set(ROOM_CODE_ALPHABET.split('')).size).toBe(ROOM_CODE_ALPHABET.length);
    expect(ROOM_CODE_ALPHABET).toMatch(/^[A-Z0-9]+$/);
  });

  it('is large enough to keep collisions negligible', () => {
    expect(ROOM_CODE_ALPHABET.length).toBe(25);
    expect(ROOM_CODE_ALPHABET.length ** ROOM_CODE_LENGTH).toBeGreaterThan(1e8);
  });
});

describe('generateRoomCode', () => {
  it('always produces valid 6-character codes', () => {
    const rng = new Rng('gen');
    for (let i = 0; i < 2000; i++) {
      const code = generateRoomCode(rng);
      expect(code).toHaveLength(ROOM_CODE_LENGTH);
      expect(isValidRoomCode(code)).toBe(true);
    }
  });

  it('is deterministic for a given rng seed', () => {
    expect(generateRoomCode(new Rng('seed-a'))).toBe(generateRoomCode(new Rng('seed-a')));
    expect(generateRoomCode(new Rng('seed-a'))).not.toBe(generateRoomCode(new Rng('seed-b')));
  });

  it('uses the whole alphabet', () => {
    const rng = new Rng('coverage');
    const seen = new Set<string>();
    for (let i = 0; i < 5000; i++) for (const ch of generateRoomCode(rng)) seen.add(ch);
    expect(seen.size).toBe(ROOM_CODE_ALPHABET.length);
  });

  it('generated codes are unchanged by normalization', () => {
    const rng = new Rng('idempotent');
    for (let i = 0; i < 500; i++) {
      const code = generateRoomCode(rng);
      expect(normalizeRoomCode(code)).toBe(code);
    }
  });
});

describe('normalizeRoomCode', () => {
  it('uppercases and strips whitespace, dashes and underscores', () => {
    expect(normalizeRoomCode('a4c7ek')).toBe('A4C7EK');
    expect(normalizeRoomCode('  a4c 7ek  ')).toBe('A4C7EK');
    expect(normalizeRoomCode('A4C-7EK')).toBe('A4C7EK');
    expect(normalizeRoomCode('A4C_7EK')).toBe('A4C7EK');
    expect(normalizeRoomCode('a4c.7ek')).toBe('A4C7EK');
  });

  it('substitutes every excluded glyph onto the canonical alphabet', () => {
    expect(normalizeRoomCode('0')).toBe('Q');
    expect(normalizeRoomCode('o')).toBe('Q');
    expect(normalizeRoomCode('1')).toBe('J');
    expect(normalizeRoomCode('i')).toBe('J');
    expect(normalizeRoomCode('l')).toBe('J');
    expect(normalizeRoomCode('2')).toBe('7');
    expect(normalizeRoomCode('z')).toBe('7');
    expect(normalizeRoomCode('5')).toBe('6');
    expect(normalizeRoomCode('s')).toBe('6');
    expect(normalizeRoomCode('8')).toBe('3');
    expect(normalizeRoomCode('b')).toBe('3');
  });

  it('maps every ambiguous glyph into the alphabet', () => {
    for (const ch of AMBIGUOUS) {
      const mapped = normalizeRoomCode(ch);
      expect(mapped).toHaveLength(1);
      expect(ROOM_CODE_ALPHABET).toContain(mapped);
    }
  });

  it('never rewrites a character that is already canonical', () => {
    for (const ch of ROOM_CODE_ALPHABET) expect(normalizeRoomCode(ch)).toBe(ch);
  });

  it('leaves unknown characters in place so validation can reject them', () => {
    expect(normalizeRoomCode('A4C7E!')).toBe('A4C7E!');
    expect(isValidRoomCode(normalizeRoomCode('A4C7E!'))).toBe(false);
  });

  it('is idempotent', () => {
    const once = normalizeRoomCode('o0-il1 sb');
    expect(normalizeRoomCode(once)).toBe(once);
  });
});

describe('isValidRoomCode', () => {
  it('accepts canonical codes', () => {
    expect(isValidRoomCode('A4C7EK')).toBe(true);
    expect(isValidRoomCode('QQQQQQ')).toBe(true);
  });

  it('rejects the wrong length', () => {
    expect(isValidRoomCode('')).toBe(false);
    expect(isValidRoomCode('A4C7E')).toBe(false);
    expect(isValidRoomCode('A4C7EKK')).toBe(false);
  });

  it('rejects illegal and ambiguous characters', () => {
    expect(isValidRoomCode('a4c7ek')).toBe(false);
    expect(isValidRoomCode('A4C7E-')).toBe(false);
    expect(isValidRoomCode('A4C7E!')).toBe(false);
    expect(isValidRoomCode('A4C7EO')).toBe(false);
    expect(isValidRoomCode('A4C7E0')).toBe(false);
  });
});

describe('seedFromRoomCode', () => {
  it('is deterministic', () => {
    expect(seedFromRoomCode('A4C7EK')).toBe(seedFromRoomCode('A4C7EK'));
  });

  it('is insensitive to how the code was typed', () => {
    expect(seedFromRoomCode('abc-def')).toBe(seedFromRoomCode('ABCDEF'));
    expect(seedFromRoomCode(' a4c 7ek ')).toBe(seedFromRoomCode('A4C7EK'));
  });

  it('matches pinned values — changing these invalidates every save', () => {
    expect(seedFromRoomCode('ABCDEF')).toBe(57586785);
    expect(seedFromRoomCode('abc-def')).toBe(57586785);
    expect(seedFromRoomCode('FORGER')).toBe(1038279096);
    expect(seedFromRoomCode('QQQQQQ')).toBe(1235656747);
    expect(seedFromRoomCode('A4C7EK')).toBe(1837563642);
  });

  it('returns a uint32 and differs between neighbouring codes', () => {
    const rng = new Rng('seeds');
    const seen = new Set<number>();
    for (let i = 0; i < 5000; i++) {
      const seed = seedFromRoomCode(generateRoomCode(rng));
      expect(Number.isInteger(seed)).toBe(true);
      expect(seed).toBeGreaterThanOrEqual(0);
      expect(seed).toBeLessThanOrEqual(0xffffffff);
      seen.add(seed);
    }
    // FNV-1a over 6-char codes: a handful of collisions would be tolerable,
    // wholesale clustering would not.
    expect(seen.size).toBeGreaterThan(4990);
  });

  it('drives identical worlds for peers who typed the code differently', () => {
    const host = new Rng(seedFromRoomCode('A4C7EK'));
    const guest = new Rng(seedFromRoomCode('a4c-7ek'));
    const hostRolls = Array.from({ length: 100 }, () => host.next());
    const guestRolls = Array.from({ length: 100 }, () => guest.next());
    expect(guestRolls).toEqual(hostRolls);
  });
});
