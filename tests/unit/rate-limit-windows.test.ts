import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The real `@upstash/ratelimit` over a Redis that runs its two fixed-window
 * scripts (INCRBY, and GET for what is left), so retries meet the shipped
 * arithmetic instead of a canned answer.
 */
const redis = vi.hoisted(() => ({
  counts: new Map<string, number>(),
  hangs: false,
}));

vi.mock("@upstash/redis", () => ({
  Redis: class {
    async evalsha(_hash: string, keys: string[], args: number[]) {
      if (redis.hangs) return new Promise(() => {});
      const key = keys[0] ?? "";
      const used = redis.counts.get(key) ?? 0;
      const limit = Number(args[0]);
      if (args.length === 1) return [limit - used, limit];
      const next = used + Number(args[2]);
      redis.counts.set(key, next);
      return [next, limit];
    }
  },
}));

import { applyRateLimit } from "@/lib/server/rate-limit";

const CLIENT = "203.0.113.60";
/** 10 seconds into a minute, early in the day. */
const START = new Date("2026-12-24T01:00:10.000Z");

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  redis.counts.clear();
  redis.hangs = false;
  globalThis.__scrutinixRateLimiters = undefined;
  globalThis.__devRateLimitStore = undefined;
});

afterEach(() => {
  vi.useRealTimers();
});

async function refusedBatch(cost = 10) {
  const result = await applyRateLimit(CLIENT, cost);
  if (result.success) throw new Error("expected the limiter to refuse");
  return result;
}

describe.each([
  ["Upstash", "production"],
  ["the in-memory fallback", "development"],
])("rate-limit windows with %s", (_name, mode) => {
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", mode);
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://example.upstash.io");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "token");
  });

  it("admits a full batch retried when it said to, all day", async () => {
    for (let batch = 1; batch <= 5; batch += 1) {
      expect((await applyRateLimit(CLIENT, 10)).success).toBe(true);
      if (batch === 5) break;
      const refused = await refusedBatch();
      expect(refused.error.message).toContain("in about a minute");
      vi.advanceTimersByTime(refused.retryAfterSeconds * 1000);
    }

    // Fifty links scanned: the day is spent by scans, not by refusals.
    vi.advanceTimersByTime(60_000);
    const spent = await refusedBatch(1);
    expect(spent.error.message).toContain("today");
  });

  it("leaves what a refused batch didn't use for smaller scans", async () => {
    await applyRateLimit(CLIENT, 7);

    expect((await refusedBatch()).remaining).toBe(3);
    expect((await applyRateLimit(CLIENT, 3)).success).toBe(true);
    expect((await applyRateLimit(CLIENT)).success).toBe(false);
  });

  it("leaves the minute alone when it is the day that refuses", async () => {
    for (const cost of [10, 10, 10, 10, 5]) {
      expect((await applyRateLimit(CLIENT, cost)).success).toBe(true);
      vi.advanceTimersByTime(60_000);
    }

    const refused = await refusedBatch();
    expect(refused.error.message).toContain("today");
    expect((await applyRateLimit(CLIENT, 5)).success).toBe(true);
  });
});

it("meters in memory, and says so, when Redis stops answering", async () => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://example.upstash.io");
  vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "token");
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  redis.hangs = true;

  const pending = applyRateLimit(CLIENT, 10);
  await vi.advanceTimersByTimeAsync(2_000);

  // Counted: nothing is left of the minute.
  expect(await pending).toMatchObject({ success: true, remaining: 0 });
  expect(warn).toHaveBeenCalledWith(
    expect.stringContaining('"event":"rate_limit.degraded"'),
  );
  warn.mockRestore();
});
