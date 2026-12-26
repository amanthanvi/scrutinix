import { afterEach, describe, expect, it, vi } from "vitest";

import { ResultCache, type RemoteCacheStore } from "@/lib/server/cache";
import {
  createPendingSignalResults,
  type AnalysisResult,
} from "@/lib/domain/types";

const NO_REMOTE = () => null;

describe("ResultCache", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("stores and returns cloned results", async () => {
    const cache = new ResultCache(2, NO_REMOTE);
    const result = buildResult("https://example.com/");

    await cache.set("key", result, 60_000);
    const cached = await cache.get("key");

    expect(cached).toEqual(result);
    expect(cached).not.toBe(result);
  });

  it("expires stale entries", async () => {
    vi.useFakeTimers();
    const cache = new ResultCache(2, NO_REMOTE);
    await cache.set("key", buildResult("https://example.com/"), 1_000);

    vi.advanceTimersByTime(1_500);
    expect(await cache.get("key")).toBeNull();
  });

  it("evicts the least recently used entry beyond maxEntries", async () => {
    const cache = new ResultCache(2, NO_REMOTE);
    await cache.set("a", buildResult("https://a.example/"), 60_000);
    await cache.set("b", buildResult("https://b.example/"), 60_000);

    // Touch "a" so "b" becomes the least recently used entry.
    await cache.get("a");
    await cache.set("c", buildResult("https://c.example/"), 60_000);

    expect(await cache.get("a")).not.toBeNull();
    expect(await cache.get("b")).toBeNull();
    expect(await cache.get("c")).not.toBeNull();
  });

  it("shares one remote read across three local misses and returns independent copies", async () => {
    const { cache, get } = cacheWithRemote();
    const stored = buildResult("https://remote.example/");
    get.mockResolvedValue({ value: stored, ttlMs: 12_000 });

    const [first, second, third] = await Promise.all([
      cache.get("remote-key"),
      cache.get("remote-key"),
      cache.get("remote-key"),
    ]);
    expect(get).toHaveBeenCalledTimes(1);
    expect(first).toEqual(stored);
    if (first) first.metadata.cacheHit = true;
    expect(second).toEqual(stored);
    expect(third).toEqual(stored);
    expect(second?.metadata).not.toBe(third?.metadata);

    expect(await cache.get("remote-key")).toEqual(stored);
    expect(get).toHaveBeenCalledOnce();
  });

  it("keeps different keys and cache instances independent", async () => {
    const { cache, get, remote } = cacheWithRemote();
    const other = new ResultCache(2, () => remote);
    const a = buildResult("https://a.example/");
    const b = buildResult("https://b.example/");
    get
      .mockResolvedValueOnce({ value: a, ttlMs: 5_000 })
      .mockResolvedValueOnce({ value: b, ttlMs: 5_000 });
    const hits = await Promise.all([
      cache.get("a"),
      cache.get("b"),
      other.get("a"),
    ]);
    expect(hits).toEqual([a, b, null]);
    expect(get).toHaveBeenCalledTimes(3);
  });

  it("isolates overlapping reads of the same key in different namespaces", async () => {
    const { cache, get } = cacheWithRemote();
    const prod = buildResult("https://prod.example/");
    const dev = buildResult("https://dev.example/");
    get
      .mockResolvedValueOnce({ value: prod, ttlMs: 5_000 })
      .mockResolvedValueOnce({ value: dev, ttlMs: 5_000 });

    vi.stubEnv("VERCEL_ENV", "production");
    const production = cache.get("key");
    vi.stubEnv("VERCEL_ENV", "development");
    const development = cache.get("key");
    expect(await Promise.all([production, development])).toEqual([prod, dev]);
    vi.stubEnv("VERCEL_ENV", "production");
    expect(await cache.get("key")).toEqual(prod);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("keeps the local cache available to previews without a shared namespace", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "");
    vi.stubEnv("VERCEL_DEPLOYMENT_ID", "");
    const { cache, remote } = cacheWithRemote();
    const stored = buildResult("https://preview.example/");

    expect(await cache.get("key")).toBeNull();
    await cache.set("key", stored);
    expect(await cache.get("key")).toEqual(stored);
    expect(remote.get).not.toHaveBeenCalled();
    expect(remote.set).not.toHaveBeenCalled();
  });

  it("rejects remote values that fail schema validation", async () => {
    const remote: RemoteCacheStore = {
      get: vi.fn(async () => ({
        value: "not-an-analysis-result",
        ttlMs: 12_000,
      })),
      set: vi.fn(async () => "OK"),
    };
    const cache = new ResultCache(2, () => remote);

    expect(await cache.get("poisoned")).toBeNull();
  });

  it("retries after a shared miss or failure without caching either", async () => {
    const { cache, get } = cacheWithRemote();
    const fresh = buildResult("https://fresh.example/");
    get
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ value: fresh, ttlMs: 5_000 });

    for (let attempt = 1; attempt <= 2; attempt++) {
      expect(await Promise.all([cache.get("key"), cache.get("key")])).toEqual([
        null,
        null,
      ]);
      expect(get).toHaveBeenCalledTimes(attempt);
    }
    expect(await cache.get("key")).toEqual(fresh);
  });

  it("gives late joiners the original one-second timeout and permits an immediate retry", async () => {
    vi.useFakeTimers();
    const { cache, get } = cacheWithRemote();
    const fresh = buildResult("https://fresh.example/");
    get
      .mockImplementationOnce(
        delayedHit(buildResult("https://old.example/"), 5_000, 1_200),
      )
      .mockResolvedValueOnce({ value: fresh, ttlMs: 5_000 });

    const first = cache.get("key");
    await vi.advanceTimersByTimeAsync(999);
    const joiner = cache.get("key");
    await vi.advanceTimersByTimeAsync(1);
    expect(await Promise.all([first, joiner])).toEqual([null, null]);
    expect(get).toHaveBeenCalledOnce();
    expect(await cache.get("key")).toEqual(fresh);
    await vi.advanceTimersByTimeAsync(200);
    expect(await cache.get("key")).toEqual(fresh);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it.each(["set", "clear"])(
    "does not hydrate from an older read after %s",
    async (action) => {
      const { cache, get } = cacheWithRemote();
      const fresh =
        action === "set" ? buildResult("https://fresh.example/") : null;
      get.mockResolvedValueOnce({
        value: buildResult("https://old.example/"),
        ttlMs: 5_000,
      });

      const old = cache.get("key");
      if (fresh) await cache.set("key", fresh);
      else cache.clear();
      expect(await old).toEqual(fresh);
      expect(await cache.get("key")).toEqual(fresh);
      expect(get).toHaveBeenCalledTimes(fresh ? 1 : 2);
    },
  );

  it.each(["clear", "set"])(
    "keeps a replacement read pending when the read before %s finishes",
    async (action) => {
      vi.useFakeTimers();
      const { cache, get } = cacheWithRemote();
      const fresh = buildResult("https://fresh.example/");
      get
        .mockImplementationOnce(
          delayedHit(buildResult("https://old.example/"), 5_000, 10),
        )
        .mockImplementationOnce(delayedHit(fresh, 5_000, 50));

      const old = cache.get("key");
      if (action === "clear") cache.clear();
      else await cache.set("key", fresh, 0); // Force the next read to go remote.
      const replacement = cache.get("key");
      await vi.advanceTimersByTimeAsync(10);
      await old;
      const joiner = cache.get("key");
      await vi.advanceTimersByTimeAsync(40);
      expect(await Promise.all([replacement, joiner])).toEqual([fresh, fresh]);
      expect(get).toHaveBeenCalledTimes(2);
    },
  );

  it("hashes keys before they reach the remote store", async () => {
    const seen: string[] = [];
    const remote: RemoteCacheStore = {
      get: vi.fn(async () => null),
      set: vi.fn(async (key: string) => {
        seen.push(key);
        return "OK";
      }),
    };
    const cache = new ResultCache(2, () => remote);

    await cache.set(
      "https://secret.example/private-path",
      buildResult("https://secret.example/private-path"),
      60_000,
    );

    expect(seen[0]).toMatch(/^sx:result:v4:local:[0-9a-f]{64}$/);
    expect(seen[0]).not.toContain("secret.example");
  });

  it("namespaces remote keys by Vercel environment and preview commit", async () => {
    const keyFor = async (env: Record<string, string>) => {
      vi.unstubAllEnvs();
      vi.stubEnv("VERCEL_ENV", "");
      vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "");
      vi.stubEnv("VERCEL_DEPLOYMENT_ID", "");
      for (const [name, value] of Object.entries(env)) {
        vi.stubEnv(name, value);
      }
      const seen: string[] = [];
      const remote: RemoteCacheStore = {
        get: vi.fn(async (key: string) => {
          seen.push(key);
          return null;
        }),
        set: vi.fn(async (key: string) => {
          seen.push(key);
          return "OK";
        }),
      };
      const cache = new ResultCache(2, () => remote);
      await cache.set(
        "https://example.com/",
        buildResult("https://example.com/"),
        60_000,
      );
      await new ResultCache(2, () => remote).get("https://example.com/");
      if (seen.length === 0) {
        return null;
      }
      return (seen[0] ?? "").split(":").slice(0, 4).join(":");
    };

    try {
      const sha = "0123456789abcdef0123456789abcdef01234567";
      expect(await keyFor({ VERCEL_ENV: "production" })).toBe(
        "sx:result:v4:production",
      );
      expect(
        await keyFor({ VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_SHA: sha }),
      ).toBe("sx:result:v4:preview-0123456789ab");
      expect(
        await keyFor({
          VERCEL_ENV: "preview",
          VERCEL_GIT_COMMIT_SHA: "x:y",
          VERCEL_DEPLOYMENT_ID: "dpl_AbC123",
        }),
      ).toBe("sx:result:v4:preview-dpl_abc123");
      // No per-deployment identity: skip the shared cache, never share one.
      expect(
        await keyFor({ VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_SHA: "x:y" }),
      ).toBeNull();
      expect(await keyFor({ VERCEL_ENV: "weird:value" })).toBe(
        "sx:result:v4:local",
      );
      expect(await keyFor({})).toBe("sx:result:v4:local");
      // Fixture verdicts are invented: never written where a real scan reads.
      expect(await keyFor({ SCRUTINIX_TEST_FIXTURES: "1" })).toBeNull();
      expect(
        await keyFor({
          SCRUTINIX_TEST_FIXTURES: "1",
          VERCEL_ENV: "production",
        }),
      ).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("survives a throwing remote store", async () => {
    const remote: RemoteCacheStore = {
      get: vi.fn(async () => {
        throw new Error("redis down");
      }),
      set: vi.fn(async () => {
        throw new Error("redis down");
      }),
    };
    const cache = new ResultCache(2, () => remote);
    const result = buildResult("https://example.com/");

    await expect(cache.set("key", result, 60_000)).resolves.toBeUndefined();
    expect(await cache.get("key")).toEqual(result);
  });

  it("does not extend the remote TTL for a slow read or a later joiner", async () => {
    vi.useFakeTimers();
    const { cache, get } = cacheWithRemote();
    const stored = buildResult("https://remote.example/");
    get.mockImplementationOnce(delayedHit(stored, 1_000, 300));

    const first = cache.get("key");
    await vi.advanceTimersByTimeAsync(200);
    const joiner = cache.get("key");
    await vi.advanceTimersByTimeAsync(100);
    expect(await Promise.all([first, joiner])).toEqual([stored, stored]);
    await vi.advanceTimersByTimeAsync(699);
    expect(await cache.get("key")).toEqual(stored);
    await vi.advanceTimersByTimeAsync(1);
    expect(await cache.get("key")).toBeNull();
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("discards a hit that expires before the remote read finishes", async () => {
    vi.useFakeTimers();
    const { cache, get } = cacheWithRemote();
    get.mockImplementationOnce(
      delayedHit(buildResult("https://old.example/"), 50, 50),
    );
    const read = cache.get("key");
    await vi.advanceTimersByTimeAsync(50);
    expect(await read).toBeNull();
    expect(await cache.get("key")).toBeNull();
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("bounds a stalled remote write", async () => {
    vi.useFakeTimers();
    const remote: RemoteCacheStore = {
      get: vi.fn(async () => null),
      set: vi.fn(() => new Promise(() => undefined)),
    };
    const cache = new ResultCache(2, () => remote);
    const result = buildResult("https://example.com/");
    const write = cache.set("key", result, 60_000);

    expect(await cache.get("key")).toEqual(result);
    expect(remote.get).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(write).resolves.toBeUndefined();
  });
});

function cacheWithRemote() {
  const get = vi.fn<RemoteCacheStore["get"]>().mockResolvedValue(null);
  const remote = { get, set: vi.fn(async () => "OK") };
  return { cache: new ResultCache(2, () => remote), get, remote };
}

function delayedHit(value: AnalysisResult, ttlMs: number, delayMs: number) {
  return async () => {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    return { value, ttlMs };
  };
}

function buildResult(url: string): AnalysisResult {
  return {
    id: "scan-1",
    url,
    verdict: "safe",
    signals: createPendingSignalResults(),
    threatInfo: null,
    metadata: {
      scanId: "scan-1",
      startedAt: "2026-03-06T00:00:00.000Z",
      completedAt: "2026-03-06T00:00:01.000Z",
      // A fresh scan stamps both; the remote layer's sanitizer would fill it.
      checkedAt: "2026-03-06T00:00:01.000Z",
      cacheHit: false,
      partialFailure: false,
      signalCount: 8,
      durationMs: 1_000,
    },
  };
}
