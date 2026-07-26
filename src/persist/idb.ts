/**
 * A minimal promise-wrapped IndexedDB key-value store.
 *
 * IndexedDB rather than localStorage for world saves, for two reasons that both
 * bite exactly the players we care about most. A populated world — 49 lands,
 * hundreds of structures, eight players' inventories — serializes well past
 * localStorage's ~5 MB origin quota, and the write that overflows it throws
 * mid-save. localStorage is also synchronous, so every autosave would block the
 * frame the player is standing in. Settings, which are a handful of small values
 * read once at boot, stay in localStorage where synchronous is a feature.
 *
 * Hand-written rather than `idb` or `localforage`: the API surface actually used
 * here is five operations over one object store, and a dependency in the save
 * path is a dependency that can change behaviour in a patch release of the one
 * subsystem where silent behaviour changes destroy player data.
 */

import type { Result } from '../core/types';
import { Err, Ok } from '../core/types';

export interface KvStore {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<void>;
  keys(): Promise<string[]>;
  clear(): Promise<void>;
  close(): void;
}

export const DEFAULT_DB_NAME = 'forger2';
export const DEFAULT_STORE_NAME = 'kv';

/**
 * Structural copy on the way in and out.
 *
 * IndexedDB stores a structured clone of whatever it is handed, so a value that
 * has been written can no longer be changed by mutating the object that was
 * passed in. The in-memory store must behave identically or it becomes a
 * strictly more forgiving fake, and the aliasing bug it hides would only ever
 * surface in a real browser — the worst place to find it.
 */
function copy<T>(v: T): T {
  if (v === undefined) return v;
  if (typeof structuredClone === 'function') return structuredClone(v);
  return JSON.parse(JSON.stringify(v)) as T;
}

/** In-memory KvStore. Used by tests and as the fallback below. */
export function memoryStore(): KvStore {
  const map = new Map<string, unknown>();
  return {
    get<T>(key: string): Promise<T | undefined> {
      return Promise.resolve(map.has(key) ? copy(map.get(key) as T) : undefined);
    },
    set<T>(key: string, value: T): Promise<void> {
      map.set(key, copy(value));
      return Promise.resolve();
    },
    delete(key: string): Promise<void> {
      map.delete(key);
      return Promise.resolve();
    },
    keys(): Promise<string[]> {
      return Promise.resolve([...map.keys()]);
    },
    clear(): Promise<void> {
      map.clear();
      return Promise.resolve();
    },
    close(): void {
      /* nothing to release */
    },
  };
}

/** Adapt one IDBRequest to a promise. */
function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = (): void => resolve(req.result);
    req.onerror = (): void => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

/**
 * Await the *transaction*, not just the request, for writes.
 *
 * A `put` request can report success and the surrounding transaction can still
 * abort afterwards — quota exceeded is the common case. Resolving on the request
 * would tell the save layer a write committed when it did not, which is exactly
 * the lie the staging-and-verify protocol in `saves.ts` exists to catch. Better
 * to not tell the lie in the first place.
 */
function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = (): void => resolve();
    tx.onabort = (): void => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    tx.onerror = (): void => reject(tx.error ?? new Error('IndexedDB transaction failed'));
  });
}

export function openIdb(
  dbName: string = DEFAULT_DB_NAME,
  storeName: string = DEFAULT_STORE_NAME,
): Promise<Result<KvStore, string>> {
  if (typeof indexedDB === 'undefined' || indexedDB === null) {
    return Promise.resolve(Err('IndexedDB is not available in this environment'));
  }

  return new Promise<Result<KvStore, string>>((resolve) => {
    let open: IDBOpenDBRequest;
    try {
      open = indexedDB.open(dbName, 1);
    } catch (e) {
      // Firefox in private browsing throws synchronously here rather than
      // failing the request.
      resolve(Err(`IndexedDB open threw: ${e instanceof Error ? e.message : String(e)}`));
      return;
    }

    open.onupgradeneeded = (): void => {
      const db = open.result;
      if (!db.objectStoreNames.contains(storeName)) db.createObjectStore(storeName);
    };
    open.onblocked = (): void => {
      // Another tab holds an older version open. Resolving rather than hanging
      // keeps boot bounded; the caller falls back to memory.
      resolve(Err('IndexedDB open is blocked by another tab'));
    };
    open.onerror = (): void => {
      resolve(Err(`IndexedDB open failed: ${open.error?.message ?? 'unknown error'}`));
    };
    open.onsuccess = (): void => {
      const db = open.result;
      if (!db.objectStoreNames.contains(storeName)) {
        db.close();
        resolve(Err(`IndexedDB database "${dbName}" has no object store "${storeName}"`));
        return;
      }
      resolve(Ok(wrapDb(db, storeName)));
    };
  });
}

function wrapDb(db: IDBDatabase, storeName: string): KvStore {
  const read = <T>(fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const tx = db.transaction(storeName, 'readonly');
    return request(fn(tx.objectStore(storeName)));
  };
  const write = async (fn: (store: IDBObjectStore) => void): Promise<void> => {
    const tx = db.transaction(storeName, 'readwrite');
    const done = transactionDone(tx);
    fn(tx.objectStore(storeName));
    await done;
  };

  return {
    async get<T>(key: string): Promise<T | undefined> {
      const v = await read<unknown>((s) => s.get(key));
      return v === undefined ? undefined : (v as T);
    },
    set<T>(key: string, value: T): Promise<void> {
      return write((s) => {
        s.put(value, key);
      });
    },
    delete(key: string): Promise<void> {
      return write((s) => {
        s.delete(key);
      });
    },
    async keys(): Promise<string[]> {
      const raw = await read<IDBValidKey[]>((s) => s.getAllKeys());
      return raw.map((k) => String(k));
    },
    clear(): Promise<void> {
      return write((s) => {
        s.clear();
      });
    },
    close(): void {
      db.close();
    },
  };
}

/**
 * Returns an in-memory store when IndexedDB is unavailable, with a warning.
 *
 * This fallback is for real users, not only for tests: IndexedDB is absent in
 * Firefox private browsing and disabled in several embedded WebViews. Losing
 * persistence for that session is bad; refusing to start the game is worse, and
 * the export/import path in `exportImport.ts` still gives those players a way to
 * carry a world out. Warn once, then continue.
 */
export async function openStoreWithFallback(
  dbName: string = DEFAULT_DB_NAME,
  storeName: string = DEFAULT_STORE_NAME,
): Promise<KvStore> {
  const opened = await openIdb(dbName, storeName);
  if (opened.ok) return opened.value;
  console.warn(`[persist] ${opened.error} — saves will not survive this session`);
  return memoryStore();
}
