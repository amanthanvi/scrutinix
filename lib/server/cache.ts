import { createHash } from "node:crypto";

import type { Redis } from "@upstash/redis";

import type { AnalysisResult } from "@/lib/domain/types";
import { sanitizeAnalysisResult } from "@/lib/domain/runtime-safety";
import { withTimeout } from "@/lib/server/http";
import { getRedisRestConfig } from "@/lib/server/redis-config";

export const FULL_RESULT_TTL_MS = 1000 * 60 * 15;
const REMOTE_CACHE_TIMEOUT_MS = 1_000;

interface RemoteCacheEntry {
  value: unknown;
  ttlMs: number;
}

/** Minimal remote store surface so tests can inject a fake. */
export interface RemoteCacheStore {
  get(key: string): Promise<RemoteCacheEntry | null>;
  set(key: string, value: AnalysisResult, ttlMs: number): Promise<unknown>;
}

interface CacheEntry {
  result: AnalysisResult;
  expiresAt: number;
}

/**
 * Layered result cache: per-process LRU in front of an optional shared
 * Upstash store. Sibling instances can reuse a result once the shared
 * write finishes. Revalidate remote values with the domain schema on read.
 */
export class ResultCache {
  private readonly pendingReads = new Map<string, Promise<CacheEntry | null>>();

  constructor(
    private readonly maxEntries = 200,
    private readonly getRemote: () => RemoteCacheStore | null = getSharedRedisStore,
    private readonly entries = new Map<string, CacheEntry>(),
  ) {}

  async get(key: string): Promise<AnalysisResult | null> {
    const { localKey, namespace } = cacheKeys(key);
    const local = this.getLocal(localKey);
    if (local || !namespace) {
      return local;
    }

    let read = this.pendingReads.get(localKey);
    if (!read) {
      const remote = this.getRemote();
      if (!remote) return null;

      read = this.readRemote(remote, remoteKey(key, namespace)).then(
        (entry) => {
          // Only the current read can hydrate the LRU or remove itself.
          // A concurrent write may have already supplied a newer result.
          if (this.pendingReads.get(localKey) !== read) {
            return this.entries.get(localKey) ?? null;
          }
          this.pendingReads.delete(localKey);
          if (entry && entry.expiresAt > Date.now()) {
            this.setLocal(localKey, entry);
          }
          return entry;
        },
      );
      this.pendingReads.set(localKey, read);
    }
    const entry = await read;
    return entry && entry.expiresAt > Date.now() ? clone(entry.result) : null;
  }

  private async readRemote(
    remote: RemoteCacheStore,
    namespacedKey: string,
  ): Promise<CacheEntry | null> {
    // PTTL was sampled during this request. Count from its start so neither
    // transit time nor a later caller gives the result extra life.
    const startedAt = Date.now();
    try {
      const entry = await withTimeout(
        remote.get(namespacedKey),
        REMOTE_CACHE_TIMEOUT_MS,
        "Shared cache read",
      );
      if (!entry || entry.ttlMs <= 0) {
        return null;
      }

      const result = sanitizeAnalysisResult(entry.value);
      return result ? { result, expiresAt: startedAt + entry.ttlMs } : null;
    } catch {
      return null;
    }
  }

  async set(
    key: string,
    result: AnalysisResult,
    ttlMs = FULL_RESULT_TTL_MS,
  ): Promise<void> {
    // A scan can return before the shared write finishes. An immediate
    // repeat in this process must hit, so keep this before the first await.
    const { localKey, namespace } = cacheKeys(key);
    this.pendingReads.delete(localKey);
    this.setLocal(localKey, {
      result: clone(result),
      expiresAt: Date.now() + ttlMs,
    });

    const remote = this.getRemote();
    if (!remote || !namespace) {
      return;
    }

    try {
      await withTimeout(
        remote.set(remoteKey(key, namespace), result, ttlMs),
        REMOTE_CACHE_TIMEOUT_MS,
        "Shared cache write",
      );
    } catch {
      // Shared cache is best-effort; the local layer already has the entry.
    }
  }

  clear() {
    this.pendingReads.clear();
    this.entries.clear();
  }

  private getLocal(key: string): AnalysisResult | null {
    const entry = this.entries.get(key);
    if (!entry) {
      return null;
    }

    if (entry.expiresAt <= Date.now()) {
      this.entries.delete(key);
      return null;
    }

    this.entries.delete(key);
    this.entries.set(key, entry);
    return clone(entry.result);
  }

  private setLocal(key: string, entry: CacheEntry) {
    this.entries.delete(key);
    this.entries.set(key, entry);

    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (!oldestKey) {
        break;
      }
      this.entries.delete(oldestKey);
    }
  }
}

declare global {
  var __analysisCache: ResultCache | undefined;
  var __analysisRedis: Promise<Redis> | null | undefined;
}

export const analysisCache = globalThis.__analysisCache ?? new ResultCache();

if (!globalThis.__analysisCache) {
  globalThis.__analysisCache = analysisCache;
}

// Keep local hits and callers joining a read off the Redis hashing path.
function cacheKeys(key: string) {
  const namespace = cacheNamespace();
  return { localKey: `${namespace ?? ""}:${key}`, namespace };
}

/**
 * Bump when cached results written by older code must not be replayed: the
 * production namespace outlives releases. v2: results from before public
 * errors could hold raw exception text (a TLS probe's OpenSSL message).
 * v3: DNS data scored IPv4 and IPv6 addresses together as one count, and
 * provider notes carried older wording (a raw certificate code, "spam
 * domain", an internal URLhaus sentence).
 * v4: blocked, refused, or timed-out lookups (SURBL, abuse.ch, DNS) read
 * as clean, domain age was rounded up, and SURBL's hacked sites were called
 * cracked software.
 */
const RESULT_CACHE_VERSION = "v4";

/** Hash cache keys so raw scanned URLs never appear as Redis keys. */
function remoteKey(key: string, namespace: string) {
  return `sx:result:${RESULT_CACHE_VERSION}:${namespace}:${createHash("sha256").update(key).digest("hex")}`;
}

/**
 * One Redis store serves every Vercel environment, so results are
 * namespaced: a preview running different code must never answer production
 * scans. Each preview commit gets its own namespace for the same reason;
 * production keeps one so the cache stays warm across releases. Outside
 * Vercel (local dev with real credentials) the namespace is "local".
 * Test fixtures score unknown hosts Safe, so they never share a cache: a
 * real server could sign what it read there.
 */
function cacheNamespace(): string | null {
  if (process.env.SCRUTINIX_TEST_FIXTURES === "1") {
    return null;
  }
  const env = process.env.VERCEL_ENV?.trim().toLowerCase();
  if (env === "production" || env === "development") {
    return env;
  }
  if (env === "preview") {
    // Fail closed: without a per-deployment identity, previews could share
    // a namespace, so they skip the shared cache instead.
    const sha = process.env.VERCEL_GIT_COMMIT_SHA?.trim().toLowerCase();
    if (sha && /^[0-9a-f]{7,40}$/.test(sha)) {
      return `preview-${sha.slice(0, 12)}`;
    }
    const deployment = process.env.VERCEL_DEPLOYMENT_ID?.trim();
    if (deployment && /^[a-zA-Z0-9_]{1,64}$/.test(deployment)) {
      return `preview-${deployment.toLowerCase()}`;
    }
    return null;
  }
  return "local";
}

function getSharedRedisStore(): RemoteCacheStore | null {
  if (globalThis.__analysisRedis === undefined) {
    const { url, token } = getRedisRestConfig();
    // Lazy import keeps @upstash/redis out of the module graph when the
    // shared cache is not configured.
    globalThis.__analysisRedis =
      url && token
        ? import("@upstash/redis").then(
            (module) => new module.Redis({ url, token }),
          )
        : null;
  }

  const redis = globalThis.__analysisRedis;
  if (!redis) {
    return null;
  }

  return {
    get: async (key) => {
      const client = await redis;
      const [value, ttlMs] = await Promise.all([
        client.get(key),
        client.pttl(key),
      ]);
      return value === null || ttlMs <= 0 ? null : { value, ttlMs };
    },
    set: async (key, value, ttlMs) =>
      (await redis).set(key, value, { px: ttlMs }),
  };
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
