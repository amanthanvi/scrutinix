"use client";

import {
  startTransition,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { getToast } from "@/components/ui/lazy-toaster";
import {
  useHistoryUndo,
  useHistoryPosition,
} from "@/components/scrutinix/scanner-visit";
import {
  getLoadedLinkParser,
  useLinkParserStatus,
  type LinkParserStatus,
} from "@/hooks/use-link-anatomy";
import {
  clearStoredHistory,
  historyUrlKey,
  isNewerScan,
  loadHistory,
  restoreStoredHistory,
  savedTime,
  saveHistory,
} from "@/lib/client/scan-history";
import { isPublicError } from "@/lib/domain/public-error";
import type { AnalysisResult, HistoryEntry } from "@/lib/domain/types";
import { verdictWord } from "@/lib/domain/verdict-guidance";

type EntriesByUrl = ReadonlyMap<string, HistoryEntry>;

// Messages, stacks and even custom exception names can contain scanned links.
const storageErrors = new Set([
  "AbortError",
  "ConstraintError",
  "DataCloneError",
  "DataError",
  "InvalidStateError",
  "NotFoundError",
  "QuotaExceededError",
  "ReadOnlyError",
  "SecurityError",
  "TransactionInactiveError",
  "UnknownError",
  "VersionError",
]);

function historyFailureCode(error: unknown) {
  if (isPublicError(error) && error.code === "validators_unavailable") {
    return error.code;
  }
  if (error instanceof DOMException && storageErrors.has(error.name)) {
    return error.name;
  }
  return "Error";
}

/** Input is in display order. Keep each winning scan in its own position. */
function newestByUrl(entries: HistoryEntry[]) {
  const latest = new Map<string, HistoryEntry>();
  for (const entry of entries) {
    const key = historyUrlKey(entry.url);
    const current = latest.get(key);
    if (current && !isNewerScan(entry, current)) continue;
    // Updating a Map value alone would keep the discarded scan's position.
    if (current) latest.delete(key);
    latest.set(key, entry);
  }
  return latest;
}

// A queued write can finish after another tab's later saves. Insert the
// group before the first equal or older save, matching the IndexedDB order.
function mergeSavedGroup(incoming: EntriesByUrl, previous: EntriesByUrl) {
  const [first] = incoming.values();
  if (!first) return previous;
  const time = savedTime(first);
  const ids = new Set(Array.from(incoming.values(), (entry) => entry.id));
  const next = new Map<string, HistoryEntry>();
  let inserted = false;
  function insertGroup() {
    for (const [key, entry] of incoming) next.set(key, entry);
    inserted = true;
  }
  for (const [key, entry] of previous) {
    if (incoming.has(key) || ids.has(entry.id)) continue;
    if (!inserted && savedTime(entry) <= time) insertGroup();
    next.set(key, entry);
  }
  if (!inserted) insertGroup();
  return next;
}

function searchText(entry: HistoryEntry, status: LinkParserStatus) {
  const parser = status === "ready" ? getLoadedLinkParser() : null;
  // Search the stored verdict and the word the row actually shows, including
  // "Look-alike" or "Unconfirmed" when the address check changes a Safe.
  const shown =
    entry.verdict === "safe" && status !== "pending"
      ? verdictWord({
          verdict: entry.verdict,
          impersonates:
            parser?.splitLinkAnatomy(parser.parse, entry.url)?.impersonates ??
            null,
          addressUnchecked: !parser,
        })
      : "";
  return [entry.url, entry.verdict, shown, entry.threatInfo?.summary]
    .join("\n")
    .toLowerCase();
}

// Keep onStoredRows stable. Changing it starts another read.
export function useScanHistory(onStoredRows?: () => void) {
  const [saved, setSaved] = useState<EntriesByUrl>(() => new Map());
  const [cleared, setCleared] = useHistoryUndo();
  const [historyQuery, setHistoryQuery] = useHistoryPosition("query");
  const [historyUnavailable, setHistoryUnavailable] = useState(false);
  const failureNotified = useRef(false);
  const parserStatus = useLinkParserStatus();

  // Loading includes validation and sometimes a lazy legacy backfill. Keep
  // writes in order with that work so a late read can't replace a fresh scan.
  const pending = useRef(Promise.resolve());
  const run = useCallback((action: string, operation: () => Promise<void>) => {
    pending.current = pending.current.then(operation).catch((error) => {
      console.warn(
        `[Scrutinix] Scan history ${action} failed.`,
        historyFailureCode(error),
      );
      if (action === "loading") {
        setHistoryUnavailable(true);
        return;
      }
      if (failureNotified.current) return;
      failureNotified.current = true;
      void getToast().then((toast) =>
        toast.error("Couldn't update scan history on this device."),
      );
    });
    return pending.current;
  }, []);

  const refresh = useCallback(async () => {
    const loaded = await loadHistory(() => {
      void getToast().then((toast) =>
        toast.error(
          "Close other Scrutinix tabs to finish updating scan history.",
        ),
      );
    }, onStoredRows);
    setSaved(newestByUrl(loaded));
    setHistoryUnavailable(false);
  }, [onStoredRows]);
  const retryHistory = useCallback(
    () => run("loading", refresh),
    [run, refresh],
  );

  useEffect(() => {
    void retryHistory();
  }, [retryHistory]);

  const addResults = useCallback(
    (...results: AnalysisResult[]) => {
      const savedAt = new Date().toISOString();
      // Show the last arrival first, even when a render contains a whole batch.
      const incoming = newestByUrl(
        results.reverse().map((result) => ({ ...result, savedAt })),
      );
      return run("saving", async () => {
        if ((await saveHistory(incoming)) === "superseded") {
          await refresh();
          setCleared(null);
          return;
        }
        startTransition(() => {
          setSaved((previous) => mergeSavedGroup(incoming, previous));
          setCleared(null);
        });
      });
    },
    [run, refresh, setCleared],
  );

  const clearHistory = useCallback(
    () =>
      run("clearing", async () => {
        const snapshot = await clearStoredHistory();
        startTransition(() => {
          setSaved(new Map());
          setCleared(snapshot);
          setHistoryQuery("");
        });
      }),
    [run, setCleared, setHistoryQuery],
  );

  const undoClearHistory = useCallback(async () => {
    if (!cleared) return;
    await run("restoring", async () => {
      await restoreStoredHistory(cleared);
      await refresh();
      setCleared(null);
    });
  }, [cleared, refresh, run, setCleared]);

  const entries = useMemo(() => [...saved.values()], [saved]);
  const query = historyQuery.trim().toLowerCase();
  // Parse at most once per saved link while typing a filter.
  const searching = Boolean(query);
  const index = useMemo(
    () =>
      searching
        ? entries.map((entry) => searchText(entry, parserStatus))
        : null,
    [entries, searching, parserStatus],
  );
  const filteredEntries = useMemo(
    () =>
      index ? entries.filter((_, i) => index[i]?.includes(query)) : entries,
    [entries, query, index],
  );

  return {
    entries,
    filteredEntries,
    historyQuery,
    setHistoryQuery,
    addResults,
    clearHistory,
    undoClearHistory,
    canUndoClear: Boolean(cleared?.length),
    retryHistory,
    historyUnavailable,
  };
}
