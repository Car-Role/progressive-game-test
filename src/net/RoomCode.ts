/**
 * Room codes. FROZEN after Wave 0.
 *
 * A room code does double duty: it is the credential a player types to join,
 * and it is the source of the world seed. That second role is why this file is
 * frozen — see `seedFromRoomCode`.
 */

import { hashString } from '../core/Rng';
import type { Rng } from '../core/Rng';

export const ROOM_CODE_LENGTH = 6;

/**
 * Canonical alphabet: A-Z and 0-9 minus every glyph that has a look-alike or
 * sound-alike partner in the set.
 *
 * Excluded: `0`/`O` (round), `1`/`I`/`L` (vertical stroke), `2`/`Z`,
 * `5`/`S`, `8`/`B`. Both members of each pair go, not just one — keeping one
 * member would still leave a player who mis-hears "ess" typing a valid but
 * wrong code, which fails as "room not found" with no hint why.
 *
 * 25 symbols gives 25^6 ~= 244 million codes, ample for concurrent rooms while
 * staying short enough to read aloud over voice chat.
 */
export const ROOM_CODE_ALPHABET = 'ACDEFGHJKMNPQRTUVWXY34679';

const ALPHABET_SET: ReadonlySet<string> = new Set(ROOM_CODE_ALPHABET.split(''));

/**
 * Recovery map for glyphs that are *not* in the alphabet.
 *
 * Every key here is excluded by construction, so a canonical code can never
 * contain one and this substitution can never corrupt a correct code. Each
 * excluded glyph maps to the alphabet member it is most often confused with in
 * the fonts and speech this game is played over. A wrong guess degrades to
 * "room not found" rather than "invalid code", which is the same outcome the
 * player would get from a typo anyway.
 */
const SUBSTITUTIONS: Readonly<Record<string, string>> = {
  // Round glyphs: Q is the only remaining O-shaped symbol.
  '0': 'Q',
  O: 'Q',
  // Vertical strokes: J keeps the descender-and-stem shape.
  '1': 'J',
  I: 'J',
  L: 'J',
  // Diagonal-with-crossbar family.
  '2': '7',
  Z: '7',
  // Upper-loop-open digits.
  '5': '6',
  S: '6',
  // B and 8 both reduce to 3's right-hand lobes.
  '8': '3',
  B: '3',
};

/** Separators and whitespace a player may paste or type; dropped, not mapped. */
const STRIPPED = /[\s\-_.]/g;

export function generateRoomCode(rng: Rng): string {
  let out = '';
  for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
    out += ROOM_CODE_ALPHABET.charAt(rng.int(0, ROOM_CODE_ALPHABET.length));
  }
  return out;
}

/**
 * Put user input into canonical form: uppercase, separators removed, known
 * look-alikes substituted.
 *
 * Characters that are neither in the alphabet nor in the substitution table are
 * left in place rather than dropped, so `isValidRoomCode` can reject them
 * instead of silently shortening the code into a different valid one.
 */
export function normalizeRoomCode(input: string): string {
  const upper = input.toUpperCase().replace(STRIPPED, '');
  let out = '';
  for (const ch of upper) {
    out += SUBSTITUTIONS[ch] ?? ch;
  }
  return out;
}

/** True only for a string already in canonical form. Callers validating user
 *  input should normalize first. */
export function isValidRoomCode(s: string): boolean {
  if (s.length !== ROOM_CODE_LENGTH) return false;
  for (const ch of s) {
    if (!ALPHABET_SET.has(ch)) return false;
  }
  return true;
}

/**
 * World seed for a room code.
 *
 * STABLE FOREVER. The seed is not stored in a save — it is re-derived from the
 * code every time a world is loaded or a peer joins. Changing this function, or
 * `hashString`, or `normalizeRoomCode`, would therefore regenerate a different
 * world for every existing save and every code already written down. There are
 * pinned code-to-seed pairs in the test file guarding exactly this.
 *
 * Normalizing before hashing is what makes the seed insensitive to how the code
 * was typed, so a player who joins with `abc-def` lands in the same world as
 * one who joins with `ABCDEF`.
 */
export function seedFromRoomCode(code: string): number {
  return hashString(normalizeRoomCode(code));
}
