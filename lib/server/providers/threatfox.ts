import { getEnv } from "@/lib/config/env";
import { threatIndicatorPhrase } from "@/lib/domain/feed-copy";
import { PublicError } from "@/lib/domain/public-error";
import { THREATFOX_HIGH_CONFIDENCE } from "@/lib/domain/reputation";
import type { ThreatFeedsData } from "@/lib/domain/types";
import { simplifyUrlForMatching } from "@/lib/domain/url";
import { asRecord, fetchWithTimeout } from "@/lib/server/http";
import { parseAbuseChTimestamp } from "@/lib/server/providers/abuse-ch";

type FeedMatch = ThreatFeedsData["matches"][number];

const THREATFOX_API = "https://threatfox-api.abuse.ch/api/v1/";
const TIMEOUT_MS = 5_000;

/**
 * abuse.ch ThreatFox IOC lookup, searched by hostname. Reuses the URLhaus
 * Auth-Key (both services share the abuse.ch account key); without a key the
 * lookup is skipped with a coverage warning rather than failing the signal.
 *
 * A domain or IP IOC names the host itself. A URL IOC names one resource:
 * on path-tenanted platforms (github.com, docs.google.com) one listed
 * release download must not convict every other repo or document. So, like
 * URLhaus, an exact URL listing convicts and a listing elsewhere on the host
 * only corroborates.
 */
export async function checkThreatFox(
  url: string,
  signal?: AbortSignal,
): Promise<{
  match: FeedMatch | null;
  warning: string | null;
  /** Set when ThreatFox can't search for the name: not an answer about it. */
  observation?: string;
}> {
  const scanned = new URL(url);
  const hostname = normalizeHostname(scanned.hostname);
  const env = getEnv();
  if (!env.URLHAUS_AUTH_KEY) {
    return {
      match: null,
      warning: "ThreatFox lookup skipped: no abuse.ch Auth-Key is configured.",
    };
  }

  const response = await fetchWithTimeout(
    THREATFOX_API,
    {
      method: "POST",
      signal,
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        "Auth-Key": env.URLHAUS_AUTH_KEY,
      },
      body: JSON.stringify({ query: "search_ioc", search_term: hostname }),
    },
    TIMEOUT_MS,
  );

  if (!response.ok) {
    throw new PublicError(
      "lookup_failed",
      `ThreatFox lookup failed with status ${response.status}.`,
    );
  }

  // Refusals come back as 200 too, so only "no_result" means no listing.
  const payload = asRecord(await response.json());
  if (payload?.query_status === "no_result") {
    return { match: null, warning: null };
  }
  // Very short names (t.co) are refused without a search. No rescan can
  // change that, so it is a note, not lost coverage.
  if (payload?.query_status === "illegal_search_term") {
    return {
      match: null,
      warning: null,
      observation:
        "ThreatFox can't search for this name, so it wasn't checked there.",
    };
  }
  if (payload?.query_status !== "ok" || !Array.isArray(payload.data)) {
    throw new PublicError(
      "lookup_failed",
      "ThreatFox didn't accept this lookup.",
    );
  }

  const scannedKey = resourceKey(scanned);
  let exact: Record<string, unknown> | undefined;
  let hostIoc: Record<string, unknown> | undefined;
  let elsewhereOnHost: Record<string, unknown> | undefined;

  for (const item of payload.data) {
    if (!item || typeof item !== "object") {
      continue;
    }

    const record = item as Record<string, unknown>;
    const ioc = typeof record.ioc === "string" ? parseIoc(record.ioc) : null;
    if (!ioc || ioc.hostname !== hostname) {
      continue;
    }

    if (ioc.resourceKey === null) {
      hostIoc = moreConfident(hostIoc, record);
    } else if (ioc.resourceKey === scannedKey) {
      exact = moreConfident(exact, record);
    } else {
      elsewhereOnHost = moreConfident(elsewhereOnHost, record);
    }
  }

  // An exact listing wins unless a host IOC is more confident: a weak URL
  // entry must not mask a strong listing of the whole host.
  if (exact && confidenceLevel(exact) >= confidenceLevel(hostIoc)) {
    return {
      match: toMatch(exact, "url", simplifyUrlForMatching(url), "this link"),
      warning: null,
    };
  }

  if (hostIoc) {
    return {
      match: toMatch(hostIoc, "host", hostname, "this host"),
      warning: null,
    };
  }

  if (elsewhereOnHost) {
    const match = toMatch(
      elsewhereOnHost,
      "host",
      hostname,
      "another link on this host",
    );
    return {
      match: {
        ...match,
        confidence: "medium",
        listedElsewhereOnHost: true,
      },
      warning: null,
    };
  }

  return { match: null, warning: null };
}

function toMatch(
  entry: Record<string, unknown>,
  matchType: NonNullable<FeedMatch["matchType"]>,
  matchedUrl: string,
  subject: string,
): FeedMatch {
  const threatType =
    typeof entry.threat_type === "string" ? entry.threat_type : null;
  const malware =
    typeof entry.malware_printable === "string" &&
    entry.malware_printable !== "Unknown malware"
      ? entry.malware_printable
      : null;
  const listedAt = parseAbuseChTimestamp(entry.first_seen);

  return {
    feed: "threatfox",
    matchedUrl,
    detail: `lists ${subject} as ${threatIndicatorPhrase(threatType, malware)}`,
    confidence:
      confidenceLevel(entry) >= THREATFOX_HIGH_CONFIDENCE ? "high" : "medium",
    matchType,
    ...(listedAt ? { listedAt } : {}),
  };
}

function confidenceLevel(entry: Record<string, unknown> | undefined) {
  return typeof entry?.confidence_level === "number"
    ? entry.confidence_level
    : 0;
}

function moreConfident(
  current: Record<string, unknown> | undefined,
  candidate: Record<string, unknown>,
) {
  return confidenceLevel(candidate) > confidenceLevel(current)
    ? candidate
    : (current ?? candidate);
}

function normalizeHostname(hostname: string) {
  return hostname.toLowerCase().replace(/\.$/, "");
}

/**
 * Host, port, path and query, without the scheme (feeds often list http://
 * while users paste https://) or a trailing slash.
 */
function resourceKey(parsed: URL) {
  const port = parsed.port ? `:${parsed.port}` : "";
  const path = parsed.pathname.replace(/\/$/, "");
  return `${normalizeHostname(parsed.hostname)}${port}${path}${parsed.search}`;
}

/** `resourceKey` is null when the IOC names only a host (domain, ip:port, or root URL). */
function parseIoc(
  ioc: string,
): { hostname: string; resourceKey: string | null } | null {
  try {
    const isUrl = ioc.includes("://");
    const parsed = new URL(isUrl ? ioc : `http://${ioc}`);
    const namesResource =
      isUrl && (parsed.pathname !== "/" || parsed.search !== "");
    return {
      hostname: normalizeHostname(parsed.hostname),
      resourceKey: namesResource ? resourceKey(parsed) : null,
    };
  } catch {
    return null;
  }
}
