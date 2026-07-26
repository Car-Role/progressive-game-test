/**
 * Save-schema migration. FROZEN after Wave 0.
 *
 * `MIGRATIONS` is empty — we are at v1 and there is nothing to migrate from.
 * The machinery and its tests exist anyway, because migration cannot be
 * retrofitted: the moment a build ships, saves exist in the wild that were
 * written by a schema no future code can recognise, and a loader without a
 * chain runner has no option but to discard them.
 *
 * Two rules for every migration added here:
 *
 *  1. It must be pure. It receives a plain object and returns a plain object;
 *     it must not reach for the clock, the RNG, `localStorage`, or any data
 *     table, because a data table's contents change between the build that
 *     wrote the save and the build that reads it.
 *  2. It must never throw. A migration exists to rescue a save; a throwing
 *     migration destroys the exact save it was written to rescue. Return the
 *     best-effort shape and let `fromSnapshot` reject it if it is still wrong —
 *     validation is the safety net, not the migration.
 *
 * The runner catches throws regardless, since rule 2 is a convention and
 * conventions are what regress.
 */

import type { Result } from '../core/types';
import { Err, Ok } from '../core/types';

/**
 * Current schema version.
 *
 * Lives here rather than in `serialize.ts` because bumping it and appending to
 * `MIGRATIONS` are the same edit, and splitting them across files is how a
 * version bump ships without its migration. `serialize.ts` re-exports it as
 * `SAVE_VERSION`.
 */
export const CURRENT_SCHEMA_VERSION = 1;

export type Migration = {
  from: number;
  to: number;
  up(s: Record<string, unknown>): Record<string, unknown>;
};

/**
 * Ordered chain, ascending. Each entry's `from` must equal the previous
 * entry's `to`; the runner reports a gap rather than guessing.
 */
export const MIGRATIONS: readonly Migration[] = [];

/** True when a save at version `v` must be upgraded before it can be loaded. */
export function needsMigration(v: number): boolean {
  return Number.isInteger(v) && v < CURRENT_SCHEMA_VERSION;
}

/**
 * Run the chain from `raw.v` up to `toVersion`.
 *
 * Exported separately from the migration list so tests can drive the runner
 * with a synthetic chain — the runner is the part that has to be right, and it
 * would otherwise be untestable until the first real migration existed.
 */
export function migrateSnapshot(
  raw: Record<string, unknown>,
  toVersion: number,
  chain: readonly Migration[] = MIGRATIONS,
): Result<Record<string, unknown>, string> {
  const from = raw['v'];
  if (typeof from !== 'number' || !Number.isInteger(from)) {
    return Err(`Save has no usable schema version (found ${JSON.stringify(from)})`);
  }
  if (from > toVersion) {
    // Distinguishable on purpose: a player opening a save from a newer build
    // must be told to update, not shown a generic corruption message and
    // certainly not have the save silently rewritten downwards.
    return Err(
      `This save is from a newer version of the game (save v${from}, this build supports v${toVersion}). ` +
        `Update the game to open it.`,
    );
  }
  if (from === toVersion) return Ok(raw);

  let current: Record<string, unknown> = raw;
  let version = from;
  // Bounded by the chain length: every applied step strictly increases the
  // version, so this cannot spin, but the explicit cap documents the intent.
  for (let steps = 0; steps <= chain.length; steps++) {
    if (version === toVersion) return Ok(current);
    const step = chain.find((m) => m.from === version);
    if (step === undefined) {
      return Err(`No migration path from save v${version} to v${toVersion}: the upgrade chain has a gap at v${version}`);
    }
    if (!Number.isInteger(step.to) || step.to <= version) {
      return Err(`Migration v${step.from} -> v${step.to} does not advance the version; the chain is malformed`);
    }
    if (step.to > toVersion) {
      return Err(`Migration v${step.from} -> v${step.to} overshoots the target v${toVersion}`);
    }
    let next: Record<string, unknown>;
    try {
      next = step.up(current);
    } catch (e) {
      return Err(
        `Migration v${step.from} -> v${step.to} threw: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
    if (typeof next !== 'object' || next === null || Array.isArray(next)) {
      return Err(`Migration v${step.from} -> v${step.to} did not return an object`);
    }
    version = step.to;
    // The runner owns `v`, not the migration: a migration that forgets to bump
    // it, or bumps it wrongly, would otherwise derail the rest of the chain.
    next['v'] = version;
    current = next;
  }
  return Err(`Migration chain did not reach v${toVersion} (stopped at v${version})`);
}
