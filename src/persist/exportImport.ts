/**
 * User-facing JSON export and import.
 *
 * This is the mitigation for the complaint that shaped the whole persistence
 * layer: players of the game this one succeeds lost worlds and had no way to get
 * them out. A plain, canonically-formatted JSON file that a player can copy to a
 * USB stick, paste into a support thread, or diff in a text editor means the worst
 * case is never "the world is gone" — it is "restore yesterday's file".
 *
 * It also has to be a plain file for the browsers where IndexedDB is unavailable
 * (see `idb.ts`): there, export is the *only* durable storage the player has.
 */

import type { Result } from '../core/types';
import type { PersistentState } from '../state/GameState';
import type { SerializeError } from '../state/serialize';
import { deserializeFromJson, serializeToJson } from '../state/serialize';

/** Strip anything that a filesystem or a Content-Disposition header would fight. */
function safeRoomPart(room: string): string {
  const cleaned = room.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return cleaned === '' ? 'world' : cleaned.slice(0, 32);
}

/**
 * Serialize for download.
 *
 * Returns the text rather than a `Blob` so this is callable — and testable — in
 * node. The caller in the UI layer wraps it; the name is kept because `Blob` is
 * what it is destined for.
 */
export function exportSaveToBlob(
  state: PersistentState,
  room: string,
  at: Date = new Date(),
): { filename: string; json: string } {
  const iso = Number.isNaN(at.getTime()) ? new Date(0) : at;
  // Date only, not a full timestamp: the filename is something a player reads and
  // sorts in a file listing, and several exports on the same day are
  // distinguished by the OS's own "(1)" suffix.
  const day = iso.toISOString().slice(0, 10);
  return {
    filename: `forger2-${safeRoomPart(room)}-${day}.json`,
    json: serializeToJson(state),
  };
}

/**
 * Parse an imported file.
 *
 * `deserializeFromJson` migrates first and then validates in full, which is
 * exactly right for this input: an imported file is untrusted. It may have been
 * written by an older build, hand-edited by a player who wanted more coins, or
 * truncated by a failed download. Nothing here trusts it further than the
 * validator does.
 */
export function importSaveFromText(text: string): Result<PersistentState, SerializeError> {
  return deserializeFromJson(text);
}

/**
 * Trigger a browser download.
 *
 * Guarded on `document` rather than assuming a DOM: `src/persist/**` is imported
 * by node-environment tests, and a module-scope or unguarded `document` reference
 * would make importing this file fail there.
 */
export function downloadSave(state: PersistentState, room: string): void {
  const { filename, json } = exportSaveToBlob(state, room);
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof Blob === 'undefined') {
    console.warn('[persist] downloadSave called without a DOM; use exportSaveToBlob instead');
    return;
  }
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    // Not appended to the document: a detached anchor click is honoured by every
    // browser we support and leaves no node to clean up if the click throws.
    a.click();
  } finally {
    // Deferred, because revoking in the same task can cancel the download in
    // Firefox before it has read the object URL.
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}
