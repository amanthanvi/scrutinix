import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";

import { createApiError } from "@/lib/server/api-error";
import { redactForLogs } from "@/lib/server/client-error";
import { withTimeout } from "@/lib/server/http";
import { logWarn } from "@/lib/server/logger";
import { getRedisRestConfig } from "@/lib/server/redis-config";

export { getRedisRestConfig };

type LimitResult =
  | {
      success: true;
      remaining: number;
      reset: number;
    }
  | {
      success: false;
      remaining: number;
      reset: number;
      /** Seconds until the denying window resets: the Retry-After value. */
      retryAfterSeconds: number;
      status: number;
      error: ReturnType<typeof createApiError>;
    };

type WindowOutcome = {
  success: boolean;
  remaining: number;
  reset: number;
};

type WindowRecord = {
  count: number;
  resetAt: number;
};

type DegradeReason = "missing_credentials" | "upstash_error";

/**
 * Independent budgets. "scan" meters `/api/analyze` (each scan fans out to
 * eight providers). "image" meters the per-result share image route, which
 * is CPU-bound but cheap next to a scan; social crawlers share IPs across
 * many users' links, so it gets a wider window and never spends scan quota.
 */
export type RateLimitTier = "scan" | "image";

const TIERS: Record<
  RateLimitTier,
  { minute: number; day: number; prefix: string }
> = {
  scan: { minute: 10, day: 50, prefix: "mud" },
  image: { minute: 30, day: 600, prefix: "og" },
};

declare global {
  var __devRateLimitStore: Map<string, WindowRecord> | undefined;
  var __scrutinixRateLimiters:
    | Partial<Record<RateLimitTier, { minute: Ratelimit; day: Ratelimit }>>
    | undefined;
}

/** Fail fast when Redis is unreachable so callers can degrade instead of stalling ~4s. */
const UPSTASH_REDIS_RETRY = {
  retries: 1,
  backoff: (retryCount: number) => Math.min(200, 50 * (retryCount + 1)),
} as const;

/**
 * How long one window may take to answer. The library's own limit is 5 s,
 * and it then admits the request without counting it.
 */
const UPSTASH_TIMEOUT_MS = 1_000;

/**
 * Rate-limit identity from request headers.
 *
 * The leftmost X-Forwarded-For hop is client-supplied and untrusted when the
 * edge does not overwrite the header. Prefer platform IPs (Vercel sets
 * x-real-ip / x-vercel-forwarded-for). Otherwise use the rightmost XFF hop
 * (typically appended by a trusted reverse proxy). Residual risk: without a
 * header-overwriting edge, clients can still spoof identity.
 */
export function getClientRateLimitId(headers: Headers): string {
  const realIp = headers.get("x-real-ip")?.trim();
  if (realIp) {
    return realIp;
  }

  const vercelForwarded = headers.get("x-vercel-forwarded-for")?.trim();
  if (vercelForwarded) {
    const hop = lastForwardedHop(vercelForwarded);
    if (hop) {
      return hop;
    }
  }

  const forwardedFor = headers.get("x-forwarded-for");
  const hop = lastForwardedHop(forwardedFor);
  return hop ?? "unknown";
}

function lastForwardedHop(value: string | null): string | undefined {
  if (!value) {
    return undefined;
  }

  const hops = value
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  return hops.at(-1);
}

function getUpstashLimiters(
  redisUrl: string,
  redisToken: string,
  tier: RateLimitTier,
) {
  const limiters = (globalThis.__scrutinixRateLimiters ??= {});
  const existing = limiters[tier];
  if (existing) {
    return existing;
  }

  const { minute, day, prefix } = TIERS[tier];
  const redis = new Redis({
    url: redisUrl,
    token: redisToken,
    retry: UPSTASH_REDIS_RETRY,
  });
  // Fixed windows, so the count is really gone at the reset we tell people
  // to wait for. A sliding window still weighs the last window then: a full
  // batch retried on time was refused, and charged, every time.
  const created = {
    minute: new Ratelimit({
      redis,
      limiter: Ratelimit.fixedWindow(minute, "1 m"),
      prefix: `${prefix}:minute`,
    }),
    day: new Ratelimit({
      redis,
      limiter: Ratelimit.fixedWindow(day, "1 d"),
      prefix: `${prefix}:day`,
    }),
  };
  limiters[tier] = created;
  return created;
}

/**
 * What a person reads when they are limited, worded from the actual wait:
 * "Try again in about a minute", "...in about 12 minutes", or, when the
 * day's budget is spent, "...in about 5 hours".
 */
export function describeRateLimitWait(
  seconds: number,
  dayLimit: boolean,
  tier: RateLimitTier = "scan",
): string {
  // Name what was actually limited: a share-image fetch is not a scan.
  const what = tier === "image" ? "share-image requests" : "scans";
  if (dayLimit || seconds >= 3600) {
    const hours = Math.max(1, Math.ceil(seconds / 3600));
    return `Too many ${what} from this connection today. Try again in about ${hours === 1 ? "an hour" : `${hours} hours`}.`;
  }
  if (seconds <= 90) {
    return `Too many ${what} from this connection. Try again in about a minute.`;
  }
  return `Too many ${what} from this connection. Try again in about ${Math.ceil(seconds / 60)} minutes.`;
}

/** The result from the windows that were counted; either one can deny. */
function toLimitResult(
  windows: { minute?: WindowOutcome; day?: WindowOutcome },
  tier: RateLimitTier,
): LimitResult {
  const counted = [windows.minute, windows.day].filter(
    (window) => window !== undefined,
  );
  const denied = counted.filter((window) => !window.success);
  const remaining = Math.min(...counted.map((window) => window.remaining));

  if (denied.length > 0) {
    // The wait is set by the windows that denied: a spent day budget is
    // not lifted when the minute window resets.
    const reset = Math.max(...denied.map((window) => window.reset));
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((reset - Date.now()) / 1000),
    );
    return {
      success: false,
      remaining,
      reset,
      retryAfterSeconds,
      status: 429,
      error: createApiError(
        "rate_limited",
        describeRateLimitWait(
          retryAfterSeconds,
          windows.day?.success === false,
          tier,
        ),
        true,
      ),
    };
  }

  return {
    success: true,
    remaining,
    reset: Math.min(...counted.map((window) => window.reset)),
  };
}

function thrownDetail(cause: unknown) {
  const message =
    cause instanceof Error
      ? cause.message
      : typeof cause === "string"
        ? cause
        : undefined;
  return message ? redactForLogs(message) : undefined;
}

function degradeToInMemory(
  identifier: string,
  cost: number,
  tier: RateLimitTier,
  reason: DegradeReason,
  cause?: unknown,
): LimitResult {
  const detail = thrownDetail(cause);

  logWarn("rate_limit.degraded", {
    mode: "in-memory",
    reason,
    ...(detail ? { detail } : {}),
    message:
      "Falling back to process-local rate limiting so analyze requests keep working.",
  });

  return applyInMemoryLimit(identifier, cost, tier);
}

export async function applyRateLimit(
  identifier: string,
  cost = 1,
  tier: RateLimitTier = "scan",
): Promise<LimitResult> {
  if (
    process.env.NODE_ENV === "development" ||
    process.env.NODE_ENV === "test"
  ) {
    return applyInMemoryLimit(identifier, cost, tier);
  }

  const { url: redisUrl, token: redisToken } = getRedisRestConfig();

  if (!redisUrl || !redisToken) {
    return degradeToInMemory(identifier, cost, tier, "missing_credentials");
  }

  try {
    const { minute: minuteLimiter, day: dayLimiter } = getUpstashLimiters(
      redisUrl,
      redisToken,
      tier,
    );

    let failure: unknown;
    const ask = (answer: Promise<WindowOutcome>) =>
      withTimeout(answer, UPSTASH_TIMEOUT_MS, "The shared rate limiter").catch(
        (error: unknown) => {
          failure ??= error;
          return undefined;
        },
      );

    const decide = (minute?: WindowOutcome, day?: WindowOutcome) => {
      if (failure) {
        // Drop the client so the next call can rebuild.
        globalThis.__scrutinixRateLimiters = undefined;
      }
      // Shared Redis already denied — never admit via process-local fallback.
      if (minute?.success === false || day?.success === false) {
        if (failure) {
          const detail = thrownDetail(failure);
          logWarn("rate_limit.partial_upstash_failure", {
            reason: "upstash_error",
            ...(detail ? { detail } : {}),
            message:
              "Preserving Upstash deny despite sibling window failure; not degrading to in-memory.",
          });
        }
        return toLimitResult({ minute, day }, tier);
      }
      return minute && day
        ? toLimitResult({ minute, day }, tier)
        : degradeToInMemory(identifier, cost, tier, "upstash_error", failure);
    };

    // The library adds the cost before it checks the limit, so a batch looks
    // at both windows first: one that doesn't fit uses up neither. Two that
    // overlap can still both look, then overrun; the second is refused.
    if (cost > 1) {
      const look = async (limiter: Ratelimit) => {
        const { remaining, reset } = await limiter.getRemaining(identifier);
        return { success: remaining >= cost, remaining, reset };
      };
      const room = decide(
        ...(await Promise.all([
          ask(look(minuteLimiter)),
          ask(look(dayLimiter)),
        ])),
      );
      if (failure || !room.success) {
        return room;
      }
    }

    // The minute window goes first: a request it refuses scans nothing, so
    // it must not spend the day's budget.
    const minute = await ask(minuteLimiter.limit(identifier, { rate: cost }));
    if (minute?.success === false) {
      return decide(minute);
    }
    return decide(
      minute,
      await ask(dayLimiter.limit(identifier, { rate: cost })),
    );
  } catch (error) {
    // Drop the singleton so the next request can rebuild against Redis if it
    // recovers; otherwise every subsequent call would keep a dead client.
    globalThis.__scrutinixRateLimiters = undefined;
    return degradeToInMemory(identifier, cost, tier, "upstash_error", error);
  }
}

/** Entry count that triggers a sweep of expired windows (one-off IPs otherwise accumulate forever). */
const STORE_SWEEP_THRESHOLD = 5_000;

function applyInMemoryLimit(
  identifier: string,
  cost: number,
  tier: RateLimitTier,
): LimitResult {
  const limits = TIERS[tier];
  // The scan tier keeps its historical keys; other tiers are namespaced.
  const key = tier === "scan" ? identifier : `${tier}:${identifier}`;
  const store =
    globalThis.__devRateLimitStore ?? new Map<string, WindowRecord>();
  globalThis.__devRateLimitStore = store;
  const now = Date.now();

  if (store.size > STORE_SWEEP_THRESHOLD) {
    for (const [key, record] of store) {
      if (record.resetAt <= now) {
        store.delete(key);
      }
    }
  }

  const windows = {
    minute: readWindow(store, `minute:${key}`, 60_000, now),
    day: readWindow(store, `day:${key}`, 86_400_000, now),
  };

  // Count only a request that fits both, so a refused one costs nothing.
  const fits = {
    minute: windows.minute.count + cost <= limits.minute,
    day: windows.day.count + cost <= limits.day,
  };
  if (fits.minute && fits.day) {
    windows.minute.count += cost;
    windows.day.count += cost;
  }

  const outcome = (name: "minute" | "day"): WindowOutcome => ({
    success: fits[name],
    remaining: limits[name] - windows[name].count,
    reset: windows[name].resetAt,
  });
  return toLimitResult(
    { minute: outcome("minute"), day: outcome("day") },
    tier,
  );
}

/** The live window for a key, started now if there is none. */
function readWindow(
  store: Map<string, WindowRecord>,
  key: string,
  windowMs: number,
  now: number,
): WindowRecord {
  const stored = store.get(key);
  if (stored && stored.resetAt > now) {
    return stored;
  }
  const started = { count: 0, resetAt: now + windowMs };
  store.set(key, started);
  return started;
}
