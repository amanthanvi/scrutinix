import { describe, expect, it, vi } from "vitest";

import { ResultCache, type RemoteCacheStore } from "@/lib/server/cache";
import {
  createPendingSignalResults,
  type AnalysisResult,
} from "@/lib/domain/types";

const NO_REMOTE = () => null;

describe("ResultCache", () => {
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
    vi.useRealTimers();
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

  it("falls back to the remote store and revalidates its contents", async () => {
    const stored = buildResult("https://remote.example/");
    const remote: RemoteCacheStore = {
      get: vi.fn(async () => ({ value: stored, ttlMs: 12_000 })),
      set: vi.fn(async () => "OK"),
    };
    const cache = new ResultCache(2, () => remote);

    const hit = await cache.get("remote-key");
    expect(hit).toMatchObject({ url: "https://remote.example/" });
    expect(remote.get).toHaveBeenCalledOnce();

    // Second read is served from the hydrated local layer.
    await cache.get("remote-key");
    expect(remote.get).toHaveBeenCalledOnce();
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

  const sha = "0123456789abcdef0123456789abcdef01234567";
  it.each<[Record<string, string>, string | null]>([
    [{}, "local"],
    [{ VERCEL_ENV: "production" }, "production"],
    [{ VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_SHA: sha }, `preview-${sha}`],
    [
      { VERCEL_ENV: "preview", VERCEL_DEPLOYMENT_ID: "dpl_AbC123" },
      "preview-dpl_AbC123",
    ],
    // No per-deployment identity: skip the shared cache, never share one.
    [{ VERCEL_ENV: "preview" }, null],
    // Fixture verdicts are invented: never written where a real scan reads.
    [{ SCRUTINIX_TEST_FIXTURES: "1" }, null],
    [{ SCRUTINIX_TEST_FIXTURES: "1", VERCEL_ENV: "production" }, null],
  ])("reads and writes %j under the namespace %s", async (env, namespace) => {
    const unset = {
      VERCEL_ENV: "",
      VERCEL_GIT_COMMIT_SHA: "",
      VERCEL_DEPLOYMENT_ID: "",
    };
    for (const [name, value] of Object.entries({ ...unset, ...env })) {
      vi.stubEnv(name, value);
    }
    const seen: string[] = [];
    const remote: RemoteCacheStore = {
      get: async (key) => {
        seen.push(key);
        return null;
      },
      set: async (key) => seen.push(key),
    };
    const url = "https://secret.example/private-path";
    await new ResultCache(2, () => remote).set(url, buildResult(url), 60_000);
    await new ResultCache(2, () => remote).get(url);

    // Hashed: the scanned link never appears in a key.
    const key = expect.stringMatching(
      new RegExp(`^sx:result:v4:${namespace}:[0-9a-f]{64}$`),
    );
    expect(seen).toEqual(namespace ? [key, key] : []);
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

  it("preserves a remote entry's remaining TTL in the local layer", async () => {
    vi.useFakeTimers();
    const stored = buildResult("https://remote.example/");
    const remote: RemoteCacheStore = {
      get: vi
        .fn()
        .mockResolvedValueOnce({ value: stored, ttlMs: 1_000 })
        .mockResolvedValueOnce(null),
      set: vi.fn(async () => "OK"),
    };
    const cache = new ResultCache(2, () => remote);

    expect(await cache.get("remote-key")).toEqual(stored);
    await vi.advanceTimersByTimeAsync(1_001);
    expect(await cache.get("remote-key")).toBeNull();
    expect(remote.get).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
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
    vi.useRealTimers();
  });
});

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
