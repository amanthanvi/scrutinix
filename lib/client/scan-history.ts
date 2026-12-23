import {
  deleteDB,
  openDB,
  unwrap,
  type DBSchema,
  type IDBPDatabase,
  type IDBPObjectStore,
} from "idb";

import {
  loadResultValidators,
  warmResultValidators,
} from "@/lib/client/result-validators";
import { yieldToBrowser } from "@/lib/client/yield-to-browser";
import type { HistoryEntry } from "@/lib/domain/types";
import { normalizeUrlInput } from "@/lib/domain/url";

type StoredEntry = HistoryEntry & { urlKey: string; batchOrder: number };
export type HistorySnapshot = StoredEntry[];

interface HistoryDatabase extends DBSchema {
  scans: {
    key: string;
    value: StoredEntry;
    indexes: {
      "by-saved-at": [string, number];
      "by-url": string;
    };
  };
}

const DATABASE_NAME = "scrutinix-v2";
const LEGACY_DATABASE_NAME = "malicious-url-detector-v2";
const STORE = "scans";
let connection: Promise<IDBPDatabase<HistoryDatabase>> | null = null;

/** Keep the original spelling in the result. Only the index uses this key. */
export function historyUrlKey(url: string) {
  const normalized = normalizeUrlInput(url);
  return normalized.ok ? normalized.value.normalizedUrl : url.trim();
}

export function savedTime(entry: HistoryEntry) {
  return entry.savedAt ? Date.parse(entry.savedAt) : -Infinity;
}

// Responses for one link can arrive out of order. Prefer the server clock
// when both completions are known, then the save time, then arrival order.
export function isNewerScan(candidate: HistoryEntry, current: HistoryEntry) {
  const byCompletion =
    Date.parse(candidate.metadata.completedAt) -
    Date.parse(current.metadata.completedAt);
  if (Number.isFinite(byCompletion) && byCompletion !== 0) {
    return byCompletion > 0;
  }
  return savedTime(candidate) > savedTime(current);
}

export async function resetHistoryDatabaseForTests() {
  const pending = connection;
  connection = null;
  (await pending?.catch(() => null))?.close();
}

function getDatabase(onBlocked?: () => void) {
  return (connection ??= openHistoryDatabase(onBlocked).catch((error) => {
    connection = null;
    throw error;
  }));
}

async function openHistoryDatabase(onBlocked?: () => void) {
  const database = await openDB<HistoryDatabase>(DATABASE_NAME, 2, {
    blocked: onBlocked,
    blocking() {
      database.close();
      connection = null;
    },
    terminated() {
      connection = null;
    },
    upgrade(db, oldVersion, _, transaction) {
      // An aborted upgrade also rejects openDB, which reports the failure.
      void transaction.done.catch(() => {});
      const store =
        oldVersion === 0
          ? db.createObjectStore(STORE, { keyPath: "id" })
          : transaction.objectStore(STORE);
      if (oldVersion) store.deleteIndex("by-saved-at");
      store.createIndex("by-saved-at", ["savedAt", "batchOrder"]);
      store.createIndex("by-url", "urlKey");
      if (oldVersion === 0) return;

      backfillIndexes(unwrap(store));
    },
  });

  return database;
}

// Keep the entire upgrade atomic, but only clone a small group of results
// at a time. Each IDB request yields to the browser before its callback.
function backfillIndexes(scans: IDBObjectStore, after?: IDBValidKey) {
  const limit = 128;
  const range =
    after === undefined ? null : IDBKeyRange.lowerBound(after, true);
  const request = scans.getAll(range, limit);
  request.onsuccess = () => {
    const rows = request.result;
    if (after === undefined && rows.length) warmResultValidators();
    for (const row of rows) {
      if (typeof row?.url === "string") {
        scans.put({ ...row, urlKey: historyUrlKey(row.url), batchOrder: 0 });
      }
    }
    if (rows.length === limit) backfillIndexes(scans, rows.at(-1).id);
  };
}

async function readEntries(values: StoredEntry[]): Promise<HistoryEntry[]> {
  if (!values.length) return [];
  const { sanitizeHistoryEntry } = await loadResultValidators();
  // The index holds the original timestamp. Sort by the recovered time,
  // with undated entries last, before choosing the latest scan per link.
  const rows: { entry: HistoryEntry; time: number; order: number }[] = [];
  let started = performance.now();
  for (const [index, value] of values.entries()) {
    // A large history can take several frames to validate. Let the browser
    // handle input between slices, without publishing a partial list.
    if (index && index % 64 === 0 && performance.now() - started >= 16) {
      await yieldToBrowser();
      started = performance.now();
    }
    const entry = sanitizeHistoryEntry(value);
    if (entry)
      rows.push({ entry, time: savedTime(entry), order: value.batchOrder });
  }
  rows.sort((a, b) => b.time - a.time || b.order - a.order);
  return rows.map(({ entry }) => entry);
}

async function migrateLegacyHistory(
  database: IDBPDatabase<HistoryDatabase>,
  onBlocked: () => void,
) {
  // On a fresh visit avoid creating and deleting a database just to probe it.
  const names = await indexedDB.databases?.();
  if (names && !names.some(({ name }) => name === LEGACY_DATABASE_NAME)) return;

  let created = false;
  const legacy = await openDB(LEGACY_DATABASE_NAME, undefined, {
    upgrade() {
      created = true;
    },
  });
  try {
    const values = legacy.objectStoreNames.contains(STORE)
      ? await legacy.getAll(STORE)
      : [];
    if (!created && !values.length) return;
    if (values.length) {
      const { sanitizeHistoryEntry } = await loadResultValidators();
      const entries = values.map((value) => {
        const entry = sanitizeHistoryEntry(value);
        // Preserve unreadable records too. They stay local and the regular
        // history reader skips them. Never replace an existing scan ID.
        return entry
          ? { ...entry, urlKey: historyUrlKey(entry.url), batchOrder: 0 }
          : (value as StoredEntry);
      });
      const tx = database.transaction(STORE, "readwrite");
      await Promise.all([
        tx.done,
        ...entries.map(async (entry) => {
          // A previous attempt can have committed before deletion failed.
          if ((await tx.store.getKey(entry.id)) === undefined) {
            await tx.store.add(entry);
          }
        }),
      ]);
    }
  } finally {
    // Keep the source open until the copy commits. Another tab's deletion
    // must wait for this import before it can offer Clear.
    legacy.close();
  }
  await deleteDB(LEGACY_DATABASE_NAME, { blocked: onBlocked });
}

// Each getAll clones its records on the main thread. Bound each copy
// without yielding the transaction to another tab between groups.
async function readStoredRows(
  store: Pick<IDBPObjectStore<HistoryDatabase>, "getAll">,
  onFirstPage?: (full: boolean) => void,
) {
  const limit = 512;
  const values: StoredEntry[] = [];
  while (true) {
    const previous = values.at(-1);
    const page = await store.getAll(
      previous ? IDBKeyRange.lowerBound(previous.id, true) : undefined,
      limit,
    );
    if (!previous && page.length) onFirstPage?.(page.length === limit);
    values.push(...page);
    if (page.length < limit) return values;
  }
}

export async function loadHistory(
  onBlocked: () => void,
  onStoredRows?: () => void,
) {
  const db = await getDatabase(onBlocked);
  // Never expose Clear or Export while an import could still bring rows back.
  await migrateLegacyHistory(db, onBlocked);
  const tx = db.transaction(STORE);
  const read = readStoredRows(tx.store, (full) => {
    onStoredRows?.();
    if (full) warmResultValidators();
  });
  const [values] = await Promise.all([read, tx.done]);
  const entries = await readEntries(values);

  // Older results lack the check list used by the evidence strip. Load
  // the verdict engine and Public Suffix List only if reconstruction is needed.
  if (
    entries.some((entry) => entry.threatInfo && !entry.threatInfo.scoredSignals)
  ) {
    try {
      const { withScoredSignals } = await import("@/lib/domain/verdict");
      return entries.map((entry) => withScoredSignals(entry));
    } catch {
      console.warn("[Scrutinix] Could not derive verdict drivers.");
    }
  }
  return entries;
}

/** Replace all spellings of a link atomically, even across browser tabs. */
export async function saveHistory(entries: ReadonlyMap<string, HistoryEntry>) {
  const [first] = entries.values();
  if (!first) return "saved";
  const [db, { sanitizeHistoryEntry }] = await Promise.all([
    getDatabase(),
    loadResultValidators(),
  ]);
  const tx = db.transaction(STORE, "readwrite");
  const index = tx.store.index("by-url");
  // Several renders can share one millisecond. Continue the order from the
  // last group at this time, even if another tab wrote it.
  const sameTime = IDBKeyRange.bound(
    [first.savedAt, 0],
    [first.savedAt, Infinity],
  );
  const last = tx.store.index("by-saved-at").openKeyCursor(sameTime, "prev");
  let superseded = false;
  await Promise.all([
    tx.done,
    ...Array.from(entries, async ([urlKey, entry], position) => {
      const [matches, prior] = await Promise.all([index.getAll(urlKey), last]);
      // A write queued behind a slow history load may have lost the race.
      if (
        matches.some((row) => {
          const stored = sanitizeHistoryEntry(row);
          return stored && isNewerScan(stored, entry);
        })
      ) {
        superseded = true;
        return;
      }
      const batchOrder = (prior?.key[1] ?? 0) + entries.size - position;
      await Promise.all([
        ...matches
          .filter((row) => row.id !== entry.id)
          .map((row) => tx.store.delete(row.id)),
        tx.store.put({ ...entry, urlKey, batchOrder }),
      ]);
    }),
  ]);
  return superseded ? "superseded" : "saved";
}

export async function clearStoredHistory() {
  const db = await getDatabase();
  // The scan that just finished may not be in React's last render yet.
  const tx = db.transaction(STORE, "readwrite");
  const clear = readStoredRows(tx.store).then(async (snapshot) => {
    await tx.store.clear();
    return snapshot;
  });
  const [snapshot] = await Promise.all([clear, tx.done]);
  return snapshot;
}

export async function restoreStoredHistory(snapshot: HistorySnapshot) {
  const [db, { sanitizeHistoryEntry }] = await Promise.all([
    getDatabase(),
    loadResultValidators(),
  ]);
  const tx = db.transaction(STORE, "readwrite");
  const restore = readStoredRows(tx.store).then(async (current) => {
    const ids = new Set(current.map((entry) => entry.id));
    const byUrl = new Map<string, StoredEntry[]>();
    for (const row of current) {
      if (!row.urlKey) continue;
      const matches = byUrl.get(row.urlKey) ?? [];
      matches.push(row);
      byUrl.set(row.urlKey, matches);
    }

    function queueRow(row: StoredEntry, writes: Promise<unknown>[]) {
      if (ids.has(row.id)) return;
      const matches = byUrl.get(row.urlKey);
      if (matches) {
        // A response saved after Clear may have completed before it. On
        // a tie, keep the scan already saved by the other tab.
        const restored = sanitizeHistoryEntry(row);
        if (!restored) return;
        const keepCurrent = matches.some((match) => {
          const entry = sanitizeHistoryEntry(match);
          return entry && !isNewerScan(restored, entry);
        });
        if (keepCurrent) return;
        for (const match of matches) writes.push(tx.store.delete(match.id));
        byUrl.set(row.urlKey, [row]);
      }
      writes.push(tx.store.add(row));
    }

    // Adding a row clones it synchronously. Give the browser time to
    // process requests between groups, keeping Undo in one transaction.
    const limit = 128;
    for (let i = 0; i < snapshot.length; i += limit) {
      const writes: Promise<unknown>[] = [];
      try {
        for (const row of snapshot.slice(i, i + limit)) {
          queueRow(row, writes);
        }
      } catch (error) {
        // Synchronous errors don't abort IndexedDB the way failed requests
        // do. Roll back earlier groups and handle the canceled requests.
        void Promise.allSettled(writes);
        tx.abort();
        throw error;
      }
      await Promise.all(writes);
    }
  });
  await Promise.all([restore, tx.done]);
}
