/**
 * Structural diff and patch over game state. FROZEN after Wave 0.
 *
 * Sending a whole snapshot every tick is not affordable on a P2P mesh, so the
 * host sends patches and only falls back to a full snapshot on join, reconnect
 * and migration. `applyPatch` is also the reactivity primitive on the client:
 * because it preserves reference identity for untouched subtrees, the UI can
 * decide what to redraw with `===` checks instead of a deep comparison.
 */

import type { Json } from '../core/types';

/**
 * Wire ops.
 *
 * These are declared locally, structurally identical to `StatePatchOp` /
 * `StatePatch` in `src/net/protocol.ts`, rather than imported from there. That
 * is deliberate: importing would make the state layer depend on the net layer,
 * which already depends on state, and the resulting cycle would be load-bearing
 * in a file that saves and host migration both go through. The net layer adapts
 * to these types, not the other way round; they are structural, so no
 * conversion code is needed at the boundary.
 */
export type PatchOp = { path: (string | number)[]; value: Json } | { path: (string | number)[]; remove: true };
export type Patch = PatchOp[];

/**
 * Recursion cap for `diff`.
 *
 * State is acyclic — `AssertJson` guarantees it — so the cap is not needed for
 * our own trees. It exists because unbounded recursion on a hostile or damaged
 * input would hang the host, and the host hanging takes the whole room down.
 * The deepest real path in this schema is around 5 levels
 * (`players.<id>.buffs.<i>.mods.<j>.value`), so 12 leaves generous headroom.
 */
const DEFAULT_MAX_DEPTH = 12;

/**
 * Longest path `applyPatch` will follow. A patch is untrusted network input; an
 * absurdly long path is either a bug or an attack, and neither deserves work.
 */
const MAX_PATCH_PATH = 64;

type Container = Record<string, unknown> | unknown[];

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const isContainer = (v: unknown): v is Container => typeof v === 'object' && v !== null;

/** 'array' | 'object' | 'primitive' — the granularity at which a type change matters. */
function shapeOf(v: unknown): 'array' | 'object' | 'primitive' {
  if (Array.isArray(v)) return 'array';
  if (isPlainObject(v)) return 'object';
  return 'primitive';
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  const sa = shapeOf(a);
  if (sa !== shapeOf(b)) return false;
  if (sa === 'primitive') return false;
  if (sa === 'array') {
    const xa = a as unknown[];
    const xb = b as unknown[];
    if (xa.length !== xb.length) return false;
    for (let i = 0; i < xa.length; i++) if (!deepEqual(xa[i], xb[i])) return false;
    return true;
  }
  const oa = a as Record<string, unknown>;
  const ob = b as Record<string, unknown>;
  const ka = Object.keys(oa);
  const kb = Object.keys(ob);
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    if (!Object.prototype.hasOwnProperty.call(ob, k)) return false;
    if (!deepEqual(oa[k], ob[k])) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// diff
// ---------------------------------------------------------------------------

/**
 * Compute the ops that turn `base` into `next`.
 *
 * Emits the shallowest sufficient op: a single changed leaf produces one op at
 * that leaf's path, not a replace of its parent subtree.
 */
export function diff(base: unknown, next: unknown, maxDepth: number = DEFAULT_MAX_DEPTH): Patch {
  const out: Patch = [];
  walk(base, next, [], Math.max(1, maxDepth), out);
  return out;
}

function walk(base: unknown, next: unknown, path: (string | number)[], depthLeft: number, out: Patch): void {
  if (base === next) return;

  // A type change is replaced whole. Descending across one — patching an object
  // key onto what is now an array, say — is how patch systems produce state
  // that is neither the old nor the new value and passes no validator.
  if (shapeOf(base) !== shapeOf(next) || !isContainer(next)) {
    if (!deepEqual(base, next)) out.push({ path: [...path], value: next as Json });
    return;
  }

  if (depthLeft <= 1) {
    if (!deepEqual(base, next)) out.push({ path: [...path], value: next as Json });
    return;
  }

  if (Array.isArray(base) && Array.isArray(next)) {
    // Arrays are diffed index-wise. That is safe *because* of the schema: the
    // only arrays in state are fixed-length (`lands` is always 49, `inventory`
    // and `hotbar` are sized by gear) or append-only (`skills`, `feats`,
    // `summonedBosses`). High-churn collections are `Record<EntityId, Entity>`
    // precisely so that index shifting never arises. A reordered array would
    // produce a large patch rather than a wrong one — expensive and visible in
    // `patchSize`, which is the failure mode we want.
    if (base.length !== next.length) {
      // A length change is a schema-level event (a backpack resize). Replacing
      // the array whole avoids having to express truncation as index removals,
      // which would make the meaning of later ops in the same patch depend on
      // whether earlier ones shifted the indices.
      out.push({ path: [...path], value: next as unknown as Json });
      return;
    }
    for (let i = 0; i < next.length; i++) {
      path.push(i);
      walk(base[i], next[i], path, depthLeft - 1, out);
      path.pop();
    }
    return;
  }

  const ob = base as Record<string, unknown>;
  const on = next as Record<string, unknown>;
  for (const k of Object.keys(on)) {
    path.push(k);
    if (!Object.prototype.hasOwnProperty.call(ob, k)) {
      out.push({ path: [...path], value: on[k] as Json });
    } else {
      walk(ob[k], on[k], path, depthLeft - 1, out);
    }
    path.pop();
  }
  for (const k of Object.keys(ob)) {
    if (!Object.prototype.hasOwnProperty.call(on, k)) {
      out.push({ path: [...path, k], remove: true });
    }
  }
}

// ---------------------------------------------------------------------------
// apply
// ---------------------------------------------------------------------------

function shallowCopy(v: Container): Container {
  return Array.isArray(v) ? v.slice() : { ...v };
}

function readKey(node: Container, key: string | number): unknown {
  return Array.isArray(node) ? node[Number(key)] : (node as Record<string, unknown>)[String(key)];
}

function writeKey(node: Container, key: string | number, value: unknown): void {
  if (Array.isArray(node)) node[Number(key)] = value;
  else (node as Record<string, unknown>)[String(key)] = value;
}

function deleteKey(node: Container, key: string | number): void {
  if (Array.isArray(node)) {
    // Never generated by `diff` (length changes replace the array whole), but a
    // patch off the network may contain it. Splicing matches JSON-Patch
    // semantics and is the only interpretation that leaves no hole.
    const i = Number(key);
    if (Number.isInteger(i) && i >= 0 && i < node.length) node.splice(i, 1);
  } else {
    delete (node as Record<string, unknown>)[String(key)];
  }
}

/**
 * Apply a patch, returning a new tree.
 *
 * Copy-on-write along each op's path only: every subtree no op touches is
 * carried over by reference, so the client's per-frame `===` checks stay cheap.
 * `owned` tracks the nodes this call created, so two ops into the same subtree
 * copy it once rather than once each.
 */
export function applyPatch<T>(base: T, patch: Patch): T {
  if (patch.length === 0) return base;
  const owned = new WeakSet<object>();
  let root: unknown = base;

  for (const op of patch) {
    if (!Array.isArray(op.path) || op.path.length > MAX_PATCH_PATH) {
      console.warn('[delta] dropping patch op with invalid or over-long path');
      continue;
    }
    if (op.path.length === 0) {
      root = 'remove' in op ? undefined : op.value;
      continue;
    }
    if (!isContainer(root)) root = typeof op.path[0] === 'number' ? [] : {};
    root = own(root as Container, owned);

    let node = root as Container;
    let bail = false;
    for (let i = 0; i < op.path.length - 1; i++) {
      const key = op.path[i] as string | number;
      let child = readKey(node, key);
      if (!isContainer(child)) {
        if ('remove' in op) {
          // Nothing to remove along a path that does not exist.
          bail = true;
          break;
        }
        child = typeof op.path[i + 1] === 'number' ? [] : {};
      }
      const nextNode = own(child as Container, owned);
      writeKey(node, key, nextNode);
      node = nextNode;
    }
    if (bail) continue;

    const last = op.path[op.path.length - 1] as string | number;
    if ('remove' in op) deleteKey(node, last);
    else writeKey(node, last, op.value);
  }
  return root as T;
}

function own(v: Container, owned: WeakSet<object>): Container {
  if (owned.has(v)) return v;
  const copy = shallowCopy(v);
  owned.add(copy);
  return copy;
}

/**
 * Apply a patch by mutating `target`.
 *
 * Used only where the caller provably owns the tree — the host applying its own
 * just-computed patch to a scratch copy. Anything the UI can observe must go
 * through `applyPatch` instead, or the `===` reactivity check sees no change.
 */
export function applyPatchInPlace<T extends object>(target: T, patch: Patch): void {
  for (const op of patch) {
    if (!Array.isArray(op.path) || op.path.length === 0 || op.path.length > MAX_PATCH_PATH) {
      console.warn('[delta] dropping patch op with invalid or over-long path');
      continue;
    }
    let node: Container = target as unknown as Container;
    let bail = false;
    for (let i = 0; i < op.path.length - 1; i++) {
      const key = op.path[i] as string | number;
      const child = readKey(node, key);
      if (!isContainer(child)) {
        if ('remove' in op) {
          bail = true;
          break;
        }
        const created: Container = typeof op.path[i + 1] === 'number' ? [] : {};
        writeKey(node, key, created);
        node = created;
      } else {
        node = child;
      }
    }
    if (bail) continue;
    const last = op.path[op.path.length - 1] as string | number;
    if ('remove' in op) deleteKey(node, last);
    else writeKey(node, last, op.value);
  }
}

/**
 * Encoded size of a patch, in UTF-16 code units.
 *
 * A proxy for bandwidth, not an exact byte count — it is used to compare a
 * patch against a full snapshot and pick the cheaper of the two, for which
 * relative size is all that matters.
 */
export function patchSize(p: Patch): number {
  return JSON.stringify(p).length;
}
