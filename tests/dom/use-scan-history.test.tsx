import "fake-indexeddb/auto";

import { deleteDB, openDB } from "idb";
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { preloadLinkParser } from "@/hooks/use-link-anatomy";
import {
  clearStoredHistory,
  loadHistory,
  resetHistoryDatabaseForTests,
  restoreStoredHistory,
} from "@/lib/client/scan-history";
import { useScanHistory } from "@/hooks/use-scan-history";
import { PublicError } from "@/lib/domain/public-error";
import {
  createPendingSignalResults,
  type AnalysisResult,
} from "@/lib/domain/types";

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

function buildResult(id: string, url: string): AnalysisResult {
  return {
    id,
    url,
    verdict: "safe",
    signals: createPendingSignalResults(),
    threatInfo: null,
    metadata: {
      scanId: id,
      startedAt: "2026-07-01T00:00:00.000Z",
      completedAt: "2026-07-01T00:00:01.000Z",
      cacheHit: false,
      partialFailure: false,
      signalCount: 8,
      durationMs: 1_000,
    },
  };
}

const legacyName = "malicious-url-detector-v2";

function openOriginalHistory(name = "scrutinix-v2") {
  return openDB(name, 1, {
    upgrade(db) {
      db.createObjectStore("scans", { keyPath: "id" }).createIndex(
        "by-saved-at",
        "savedAt",
      );
    },
  });
}

beforeEach(async () => {
  await resetHistoryDatabaseForTests();
  await deleteDB("scrutinix-v2");
  await deleteDB(legacyName);
});

describe("useScanHistory", () => {
  it("adds, clears, and restores entries", async () => {
    const { result } = renderHook(() => useScanHistory());

    await act(async () => {
      await result.current.addResults(buildResult("a", "https://a.example/"));
      await result.current.addResults(buildResult("b", "https://b.example/"));
    });

    await waitFor(() => {
      expect(result.current.entries).toHaveLength(2);
    });
    // Newest first.
    expect(result.current.entries[0]?.id).toBe("b");

    await act(async () => {
      await result.current.clearHistory();
    });
    await waitFor(() => {
      expect(result.current.entries).toHaveLength(0);
    });
    expect(result.current.canUndoClear).toBe(true);

    await act(async () => {
      await result.current.undoClearHistory();
    });
    await waitFor(() => {
      expect(result.current.entries).toHaveLength(2);
    });
    expect(result.current.historyUnavailable).toBe(false);
  });

  it("undo restores a scan that finished just before clear", async () => {
    const { result } = renderHook(() => useScanHistory());
    await act(() =>
      result.current.addResults(buildResult("a", "https://a.example/")),
    );
    await act(async () => {
      const saving = result.current.addResults(
        buildResult("b", "https://b.example/"),
      );
      const clearing = result.current.clearHistory();
      await Promise.all([saving, clearing]);
    });
    await act(() => result.current.undoClearHistory());
    expect(result.current.entries.map((entry) => entry.id).sort()).toEqual([
      "a",
      "b",
    ]);
  });

  it("undo keeps a newer scan of the same link saved from another tab", async () => {
    const first = renderHook(() => useScanHistory());
    await act(() =>
      first.result.current.addResults(
        buildResult("a", "https://a.example/"),
        buildResult("old", "https://b.example/"),
      ),
    );
    await act(() => first.result.current.clearHistory());
    const other = renderHook(() => useScanHistory());
    await act(() =>
      other.result.current.addResults(
        buildResult("new", "https://B.example:443/#section"),
      ),
    );
    await act(() => first.result.current.undoClearHistory());
    const ids = () =>
      first.result.current.entries.map((entry) => entry.id).sort();
    expect(ids()).toEqual(["a", "new"]);
    const db = await openDB("scrutinix-v2");
    try {
      expect(await db.getAllKeys("scans")).toEqual(["a", "new"]);
    } finally {
      db.close();
    }
  });

  it("undo replaces a delayed result with the later completion it cleared", async () => {
    const first = renderHook(() => useScanHistory());
    const newer = buildResult("newer", "https://a.example/");
    newer.metadata.completedAt = "2026-07-01T00:00:02.000Z";
    newer.verdict = "malicious";
    await act(() => first.result.current.addResults(newer));
    await act(() => first.result.current.clearHistory());

    const other = renderHook(() => useScanHistory());
    await act(() =>
      other.result.current.addResults(
        buildResult("delayed", "https://A.example:443/#top"),
        buildResult("unrelated", "https://b.example/"),
      ),
    );
    await act(() => first.result.current.undoClearHistory());

    const db = await openDB("scrutinix-v2");
    try {
      expect(await db.getAllKeys("scans")).toEqual(["newer", "unrelated"]);
    } finally {
      db.close();
    }
    for (const tab of [first, other]) {
      await act(() => tab.result.current.retryHistory());
      expect(tab.result.current.filteredEntries).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: "newer", verdict: "malicious" }),
        ]),
      );
    }
  });

  it("writes a batch once and keeps arrival order when both timestamps tie", async () => {
    const { result } = renderHook(() => useScanHistory());
    await act(() =>
      result.current.addResults(buildResult("first", "https://a.example/")),
    );
    vi.useFakeTimers({ toFake: ["Date"] });
    const transaction = vi.spyOn(IDBDatabase.prototype, "transaction");
    try {
      await act(() =>
        result.current.addResults(
          buildResult("duplicate", "https://a.example/"),
          buildResult("second", "https://b.example/"),
          buildResult("last", "https://A.example:443/#top"),
        ),
      );
      expect(
        transaction.mock.calls.filter(([, mode]) => mode === "readwrite"),
      ).toHaveLength(1);
      expect(result.current.entries.map((entry) => entry.id)).toEqual([
        "last",
        "second",
      ]);
      // A second group in the same millisecond must still sort ahead of
      // this batch, even when its scan ID sorts before either of theirs.
      await act(() =>
        result.current.addResults(buildResult("a", "https://c.example/")),
      );
    } finally {
      transaction.mockRestore();
      vi.useRealTimers();
    }
    const reopened = renderHook(() => useScanHistory());
    await waitFor(() =>
      expect(reopened.result.current.entries.map((entry) => entry.id)).toEqual([
        "a",
        "last",
        "second",
      ]),
    );
  });

  it.each([
    { delay: 1_000, queueNewer: false, expected: ["newer", "other"] },
    { delay: 0, queueNewer: false, expected: ["other", "newer"] },
    { delay: 1_000, queueNewer: true, expected: ["other", "newer"] },
    { delay: 0, queueNewer: true, expected: ["newer", "other"] },
  ])(
    "keeps history and export in save order across tabs ($delay ms apart, newer scan queued: $queueNewer)",
    async ({ delay, queueNewer, expected }) => {
      let release!: () => void;
      const held = new Promise<IDBDatabaseInfo[]>((resolve) => {
        release = () => resolve([]);
      });
      const probe = vi.spyOn(indexedDB, "databases").mockReturnValueOnce(held);
      const first = renderHook(() => useScanHistory());
      try {
        await waitFor(() => expect(probe).toHaveBeenCalled());
        vi.useFakeTimers({ toFake: ["Date"] });
        const newer = buildResult("newer", "https://a.example/");
        newer.metadata.completedAt = "2026-07-01T00:00:02.000Z";
        newer.verdict = "malicious";
        const batch = [
          buildResult("earlier", "https://A.example:443/#first"),
          buildResult("other", "https://b.example/"),
        ];
        const pending = first.result.current.addResults(
          ...(queueNewer ? [newer] : batch),
        );
        vi.setSystemTime(Date.now() + delay);
        const second = renderHook(() => useScanHistory());
        await act(() =>
          second.result.current.addResults(...(queueNewer ? batch : [newer])),
        );
        release();
        await act(() => pending);
      } finally {
        release();
        probe.mockRestore();
        vi.useRealTimers();
      }
      expect(first.result.current.entries.map((entry) => entry.id)).toEqual(
        expected,
      );
      expect(first.result.current.filteredEntries.map((row) => row.id)).toEqual(
        expected,
      );
      const reopened = renderHook(() => useScanHistory());
      await waitFor(() =>
        expect(
          reopened.result.current.entries.map((entry) => entry.id),
        ).toEqual(expected),
      );
    },
  );

  it("keeps the later server completion when the older response arrives last", async () => {
    const url = "https://a.example/";
    const newer = buildResult("newer", url);
    newer.verdict = "malicious";
    newer.metadata.completedAt = "2026-07-01T00:00:02.000Z";
    const { result } = renderHook(() => useScanHistory());
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      await act(() => result.current.addResults(newer));
      vi.setSystemTime(Date.now() + 1_000);
      await act(() => result.current.addResults(buildResult("older", url)));
    } finally {
      vi.useRealTimers();
    }
    expect(result.current.entries.map((row) => row.id)).toEqual(["newer"]);
    await act(() => result.current.retryHistory());
    expect(result.current.entries.map((row) => row.id)).toEqual(["newer"]);
  });

  it("persists entries across hook instances", async () => {
    const first = renderHook(() => useScanHistory());
    await act(async () => {
      await first.result.current.addResults(
        buildResult("persisted", "https://persisted.example/"),
      );
    });
    first.unmount();

    const second = renderHook(() => useScanHistory());
    await waitFor(() => {
      expect(second.result.current.entries).toHaveLength(1);
    });
    expect(second.result.current.entries[0]?.url).toBe(
      "https://persisted.example/",
    );
  });

  it("searches legacy verdicts defensively and case-insensitively", async () => {
    const { result } = renderHook(() => useScanHistory());
    const missingVerdict = {
      ...buildResult("missing-verdict", "https://legacy.example/"),
      verdict: undefined,
    } as unknown as AnalysisResult;
    const uppercaseVerdict = {
      ...buildResult("uppercase-verdict", "https://case.example/"),
      verdict: "SAFE",
    } as unknown as AnalysisResult;

    await act(async () => {
      await result.current.addResults(missingVerdict);
      await result.current.addResults(uppercaseVerdict);
    });
    act(() => result.current.setHistoryQuery("safe"));

    await waitFor(() => {
      expect(result.current.filteredEntries.map((entry) => entry.id)).toEqual([
        "uppercase-verdict",
      ]);
    });
  });

  it("finds a Safe look-alike by the word its row shows", async () => {
    await preloadLinkParser();
    const { result } = renderHook(() => useScanHistory());
    await act(async () => {
      await result.current.addResults(
        buildResult("look-alike", "https://paypal.com.secure-login.xyz/verify"),
      );
      await result.current.addResults(
        buildResult("plain", "https://example.com/"),
      );
    });
    act(() => result.current.setHistoryQuery("look-alike"));

    await waitFor(() => {
      expect(result.current.filteredEntries.map((entry) => entry.id)).toEqual([
        "look-alike",
      ]);
    });
  });

  it("isolates unknown verdicts through the history query", async () => {
    const { result } = renderHook(() => useScanHistory());
    const unknownResult = {
      ...buildResult("unknown", "https://unreachable.example/"),
      verdict: "unknown" as const,
    };

    await act(async () => {
      await result.current.addResults(
        buildResult("safe", "https://reachable.example/"),
      );
      await result.current.addResults(unknownResult);
    });
    act(() => result.current.setHistoryQuery("unknown"));

    await waitFor(() => {
      expect(result.current.filteredEntries.map((entry) => entry.id)).toEqual([
        "unknown",
      ]);
    });
  });

  it("keeps only the latest scan per link, across batch and single scans", async () => {
    // A 5-URL batch after earlier single scans of some of the same links
    // used to leave 9 entries: one per scan, never replaced.
    const first = renderHook(() => useScanHistory());
    await act(async () => {
      await first.result.current.addResults(
        buildResult("single-a", "https://a.example/"),
      );
      await first.result.current.addResults(
        buildResult("single-b", "https://b.example/"),
      );
    });

    await act(async () => {
      await Promise.all(
        ["a", "b", "c", "d", "e"].map((name) =>
          first.result.current.addResults(
            buildResult(`batch-${name}`, `https://${name}.example/`),
          ),
        ),
      );
    });

    await waitFor(() => {
      expect(first.result.current.entries).toHaveLength(5);
    });
    expect(
      first.result.current.entries.map((entry) => entry.id).sort(),
    ).toEqual(["batch-a", "batch-b", "batch-c", "batch-d", "batch-e"]);

    // Spelling variants of one link are the same link.
    await act(async () => {
      await first.result.current.addResults(
        buildResult("rescan-a", "https://A.example:443/#top"),
      );
    });
    await waitFor(() => {
      expect(first.result.current.entries[0]?.id).toBe("rescan-a");
    });
    expect(first.result.current.entries).toHaveLength(5);
    first.unmount();

    // The replacement is persisted, not just hidden in memory.
    const second = renderHook(() => useScanHistory());
    await waitFor(() => {
      expect(second.result.current.entries).toHaveLength(5);
    });
    expect(
      second.result.current.entries.some((entry) => entry.id === "batch-a"),
    ).toBe(false);
  });

  it("upgrades spelling variants without losing old rows and replaces only that URL without walking the store", async () => {
    const db = await openOriginalHistory();
    for (const [id, url, day] of [
      ["old", "https://DUP.example:443/#top", "01"],
      ["new", "dup.example", "02"],
      ["other", "https://dup.example/Details", "03"],
    ] as const) {
      await db.put("scans", {
        ...buildResult(id, url),
        savedAt: `2026-07-${day}T00:00:00.000Z`,
      });
    }
    db.close();

    const { result } = renderHook(() => useScanHistory());
    const ids = () => result.current.entries.map((entry) => entry.id);
    await waitFor(() => expect(ids()).toEqual(["other", "new"]));

    const upgraded = await openDB("scrutinix-v2");
    // The save looks its link up in the index: IDBIndex, not the store.
    const walks = (["getAll", "openCursor"] as const).map((method) =>
      vi.spyOn(IDBObjectStore.prototype, method),
    );
    try {
      expect(await upgraded.count("scans")).toBe(3);
      await act(() =>
        result.current.addResults(
          buildResult("rescan", "https://dup.example/"),
        ),
      );
      expect(ids()).toEqual(["rescan", "other"]);
      expect(await upgraded.getAllKeys("scans")).toEqual(["other", "rescan"]);
      for (const walk of walks) expect(walk).not.toHaveBeenCalled();
    } finally {
      for (const walk of walks) walk.mockRestore();
      upgraded.close();
    }
  });

  it.each([0, "unknown", undefined, "2026-06-31T00:00:00Z"])(
    "recovers a legacy save time of %s before choosing a verdict",
    async (savedAt) => {
      const db = await openOriginalHistory();
      const url = "https://a.example/";
      await db.put("scans", {
        ...buildResult("old", url),
        savedAt: "2026-07-02T00:00:00Z",
      });
      await db.put("scans", {
        ...buildResult("new", url),
        metadata: { completedAt: "2026-07-03T00:00:00Z" },
        savedAt,
        verdict: "malicious",
      });
      db.close();

      const { result } = renderHook(() => useScanHistory());
      await waitFor(() => expect(result.current.entries).toHaveLength(1));
      expect(result.current.entries[0]).toMatchObject({
        id: "new",
        verdict: "malicious",
        savedAt: "2026-07-03T00:00:00Z",
      });
    },
  );

  it("keeps the winning scan's own position across a batch and a reload", async () => {
    const url = "https://a.example/";
    const earlier = buildResult("a", url);
    const later = buildResult("b", url);
    later.metadata.completedAt = "2026-07-01T00:00:02.000Z";
    later.verdict = "malicious";
    const db = await openOriginalHistory();
    const savedAt = "2026-07-01T00:00:03Z";
    await db.put("scans", { ...earlier, savedAt });
    await db.put("scans", { ...later, savedAt });
    db.close();

    const { result } = renderHook(() => useScanHistory());
    const ids = () => result.current.entries.map((entry) => entry.id);
    await waitFor(() => expect(ids()).toEqual(["b"]));
    const middle = buildResult("middle", "https://other.example/");
    await act(() => result.current.addResults(later, middle, earlier));
    expect(ids()).toEqual(["middle", "b"]);
    await act(() => result.current.retryHistory());
    expect(ids()).toEqual(["middle", "b"]);
  });

  it("never lets the time of reading an undated row outrank a fresh result", async () => {
    const db = await openOriginalHistory();
    const url = "https://a.example/";
    await db.put("scans", {
      ...buildResult("undated", url),
      savedAt: 0,
      metadata: {},
    });
    db.close();
    const { result } = renderHook(() => useScanHistory());
    await waitFor(() => expect(result.current.entries).toHaveLength(1));
    const original = result.current.entries[0];

    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      await act(async () => {
        const write = result.current.addResults({
          ...buildResult("fresh", url),
          verdict: "malicious",
        });
        vi.setSystemTime(Date.now() + 1_000);
        await write;
      });
    } finally {
      vi.useRealTimers();
    }
    await act(() => result.current.retryHistory());
    expect(result.current.entries[0]).toMatchObject({
      id: "fresh",
      verdict: "malicious",
    });
    expect(original?.savedAt).toBe("");
  });

  it("retries a partially copied legacy database before allowing Clear or Export", async () => {
    const original = await openOriginalHistory();
    const copied = {
      ...buildResult("a", "https://a.example/"),
      savedAt: "2026-07-01T00:00:00Z",
    };
    await original.put("scans", { ...copied, verdict: "suspicious" });
    original.close();
    const legacy = await openOriginalHistory(legacyName);
    await legacy.put("scans", copied);
    await legacy.put("scans", {
      ...copied,
      id: "b",
      url: "https://b.example/",
    });
    legacy.close();

    const cleanup = vi
      .spyOn(indexedDB, "deleteDatabase")
      .mockImplementationOnce(() => {
        throw new DOMException("Interrupted cleanup", "AbortError");
      });
    const { result } = renderHook(() => useScanHistory());
    try {
      await waitFor(() => expect(result.current.historyUnavailable).toBe(true));
      expect(result.current.entries).toHaveLength(0);
    } finally {
      cleanup.mockRestore();
    }
    await act(() => result.current.retryHistory());
    expect(result.current.entries).toHaveLength(2);
    expect(result.current.entries.find((row) => row.id === "a")?.verdict).toBe(
      "suspicious",
    );
    expect(
      (await indexedDB.databases()).some(({ name }) => name === legacyName),
    ).toBe(false);
    await act(() => result.current.clearHistory());
    await act(() => result.current.retryHistory());
    expect(result.current.entries).toHaveLength(0);
  });

  it("keeps Clear and Undo atomic across groups and allows retry after abort", async () => {
    await loadHistory(() => {});
    const other = await openDB("scrutinix-v2");
    const rows = Array.from({ length: 620 }, (_, i) => ({
      id: String(i).padStart(4, "0"),
      extra: i,
    }));
    try {
      const seed = other.transaction("scans", "readwrite");
      await Promise.all([seed.done, ...rows.map((row) => seed.store.add(row))]);

      const getAll = IDBObjectStore.prototype.getAll;
      let pages = 0;
      const reads = vi
        .spyOn(IDBObjectStore.prototype, "getAll")
        .mockImplementation(function (this: IDBObjectStore, ...args) {
          const request = getAll.apply(this, args);
          if (++pages === 2)
            request.addEventListener("success", () => this.transaction.abort());
          return request;
        });
      try {
        await expect(clearStoredHistory()).rejects.toThrow();
      } finally {
        reads.mockRestore();
      }
      expect(await other.getAll("scans")).toEqual(rows);
      const snapshot = await clearStoredHistory();
      expect(snapshot).toEqual(rows);
      expect(await other.count("scans")).toBe(0);

      // Unlike a request error, a synchronous clone failure doesn't
      // automatically roll back the writes in earlier groups.
      const uncloneable = { ...snapshot[145]!, extra: () => {} };
      await expect(
        restoreStoredHistory(snapshot.with(145, uncloneable)),
      ).rejects.toMatchObject({ name: "DataCloneError" });
      expect(await other.count("scans")).toBe(0);

      const add = IDBObjectStore.prototype.add;
      let queued = 0;
      let firstGroup = 0;
      const writes = vi
        .spyOn(IDBObjectStore.prototype, "add")
        .mockImplementation(function (this: IDBObjectStore, ...args) {
          const request = add.apply(this, args);
          const index = ++queued;
          request.addEventListener("success", () => {
            if (index === 1) firstGroup = queued;
            if (index === 145) this.transaction.abort();
          });
          return request;
        });
      try {
        await expect(restoreStoredHistory(snapshot)).rejects.toThrow();
        expect(firstGroup).toBeLessThan(rows.length);
      } finally {
        writes.mockRestore();
      }
      expect(await other.count("scans")).toBe(0);
      // Never replace a row saved by another tab under the same key.
      const later = { id: "0500", extra: -1 };
      await other.add("scans", later);
      await restoreStoredHistory(snapshot);
      expect(await other.getAll("scans")).toEqual(rows.with(500, later));
    } finally {
      other.close();
    }
  });

  it("reads a large history in bounded groups from one snapshot", async () => {
    await loadHistory(() => {});
    const other = await openDB("scrutinix-v2");
    const last = "1100";
    try {
      const seed = other.transaction("scans", "readwrite");
      for (let index = 1; index <= Number(last); index++) {
        const id = String(index).padStart(4, "0");
        const url = `https://example.org/${id}`;
        // Unreadable records still have a storage key to advance past.
        const row =
          index % 512 === 0
            ? { id }
            : {
                ...buildResult(id, url),
                urlKey: url,
                savedAt: "2026-07-02T00:00:00.000Z",
                batchOrder: index,
              };
        void seed.store.put(row);
      }
      await seed.done;

      let removal: Promise<void> | undefined;
      const reads = vi.spyOn(IDBObjectStore.prototype, "getAll");
      try {
        const rows = await loadHistory(
          () => {},
          () => {
            removal = other.delete("scans", last);
          },
        );
        await removal;
        expect(await other.get("scans", last)).toBeUndefined();
        expect(reads.mock.calls.length).toBeGreaterThan(1);
        expect(rows).toHaveLength(1098);
        expect(rows[0]?.id).toBe(last);
        expect(rows.at(-1)?.id).toBe("0001");
      } finally {
        reads.mockRestore();
      }
    } finally {
      other.close();
    }
  });

  it("keeps a large read private until it finishes and queues a new scan behind it", async () => {
    const first = renderHook(() => useScanHistory());
    const rows = Array.from({ length: 130 }, (_, index) =>
      buildResult(String(index), `https://example.org/${index}`),
    );
    await act(() => first.result.current.addResults(...rows));
    first.unmount();

    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const pause = vi.fn(() => held);
    vi.stubGlobal("scheduler", { yield: pause });
    let time = 0;
    const clock = vi
      .spyOn(performance, "now")
      .mockImplementation(() => (time += 20));
    try {
      const { result } = renderHook(() => useScanHistory());
      await waitFor(() => expect(pause).toHaveBeenCalled());
      expect(result.current.entries).toHaveLength(0);
      const saving = result.current.addResults(
        buildResult("new", "https://new.example/"),
      );
      await act(async () => {
        release();
        await saving;
      });
      expect(result.current.entries).toHaveLength(131);
      expect(result.current.entries[0]?.id).toBe("new");
    } finally {
      release();
      clock.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("rolls back an interrupted upgrade and retries across multiple groups of old rows", async () => {
    const db = await openOriginalHistory();
    const rows = Array.from({ length: 260 }, (_, index) => ({
      ...buildResult(String(index), `https://example.org/${index}`),
      savedAt: "2026-07-02T00:00:00.000Z",
      extra: index,
    }));
    const seed = db.transaction("scans", "readwrite");
    await Promise.all([seed.done, ...rows.map((row) => seed.store.put(row))]);
    db.close();

    const open = indexedDB.open.bind(indexedDB);
    const interrupt = vi
      .spyOn(indexedDB, "open")
      .mockImplementationOnce((name, version) => {
        const request = open(name, version);
        request.addEventListener("upgradeneeded", () => {
          const tx = request.transaction!;
          tx.objectStore("scans").count().onsuccess = () => tx.abort();
        });
        return request;
      });
    const { result } = renderHook(() => useScanHistory());
    try {
      await waitFor(() => expect(result.current.historyUnavailable).toBe(true));
    } finally {
      interrupt.mockRestore();
    }

    const original = await openOriginalHistory();
    try {
      expect(await original.count("scans")).toBe(rows.length);
      expect(await original.get("scans", "0")).toEqual(rows[0]);
    } finally {
      original.close();
    }
    await act(() => result.current.retryHistory());
    expect(result.current.entries).toHaveLength(rows.length);
    const upgraded = await openDB("scrutinix-v2");
    try {
      expect(await upgraded.countFromIndex("scans", "by-url")).toBe(
        rows.length,
      );
      expect(
        await upgraded.getFromIndex(
          "scans",
          "by-url",
          "https://example.org/99",
        ),
      ).toMatchObject({ id: "99", extra: 99 });
    } finally {
      upgraded.close();
    }
  });

  it("does not leave an invisible filter hiding scans saved after clearing history", async () => {
    const { result } = renderHook(() => useScanHistory());
    await act(async () => {
      for (const name of ["a", "b", "c", "d"]) {
        await result.current.addResults(
          buildResult(name, `https://${name}.example/`),
        );
      }
    });
    act(() => result.current.setHistoryQuery("a.example"));
    await act(() => result.current.clearHistory());
    await act(() =>
      result.current.addResults(buildResult("fresh", "https://fresh.example/")),
    );
    expect(result.current.historyQuery).toBe("");
    expect(result.current.filteredEntries.map((entry) => entry.id)).toEqual([
      "fresh",
    ]);
    expect(result.current.canUndoClear).toBe(false);
  });

  it.each([
    ["QuotaExceededError", new DOMException("sensitive", "QuotaExceededError")],
    [
      "validators_unavailable",
      new PublicError("validators_unavailable", "sensitive"),
    ],
    ["Error", new DOMException("sensitive", "https://sensitive.example/")],
  ] as const)(
    "logs only the safe history failure category %s",
    async (category, error) => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const open = vi.spyOn(indexedDB, "open").mockImplementationOnce(() => {
        throw error;
      });
      try {
        const { result } = renderHook(() => useScanHistory());
        await waitFor(() =>
          expect(result.current.historyUnavailable).toBe(true),
        );
        expect(warn.mock.calls).toEqual([
          ["[Scrutinix] Scan history loading failed.", category],
        ]);
      } finally {
        open.mockRestore();
        warn.mockRestore();
      }
    },
  );

  it("degrades to historyUnavailable instead of throwing when IndexedDB is broken", async () => {
    const openSpy = vi.spyOn(indexedDB, "open").mockImplementation(() => {
      throw new Error("IndexedDB is disabled in this session.");
    });

    const { result } = renderHook(() => useScanHistory());

    await waitFor(() => {
      expect(result.current.historyUnavailable).toBe(true);
    });

    // Mutations must not produce unhandled rejections either.
    await act(async () => {
      await result.current.addResults(buildResult("x", "https://x.example/"));
      await result.current.clearHistory();
    });
    expect(result.current.entries).toHaveLength(0);

    openSpy.mockRestore();
    await act(() => result.current.retryHistory());
    expect(result.current.historyUnavailable).toBe(false);
    await act(() =>
      result.current.addResults(buildResult("recovered", "https://y.example/")),
    );
    expect(result.current.entries.map((entry) => entry.id)).toEqual([
      "recovered",
    ]);
  });
});

vi.mock("@/components/ui/lazy-toaster", () => ({
  getToast: async () => (await import("sonner")).toast,
}));
