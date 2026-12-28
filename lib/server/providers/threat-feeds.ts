import { getEnv } from "@/lib/config/env";
import { countOf } from "@/lib/domain/copy";
import { describeFeedMatch, humanizeThreatType } from "@/lib/domain/feed-copy";
import { PublicError } from "@/lib/domain/public-error";
import { getRegistrableDomain } from "@/lib/domain/registrable-domain";
import { isSharedPlatformHost } from "@/lib/domain/shared-platforms";
import type { ThreatFeedsData } from "@/lib/domain/types";
import { simplifyUrlForMatching } from "@/lib/domain/url";
import { checkFailureMessage } from "@/lib/server/client-error";
import { asRecord, fetchWithTimeout } from "@/lib/server/http";
import { parseAbuseChTimestamp } from "@/lib/server/providers/abuse-ch";
import { queryDnsbls } from "@/lib/server/providers/dnsbl";
import { checkOpenPhishFeed } from "@/lib/server/providers/openphish-feed";
import { checkThreatFox } from "@/lib/server/providers/threatfox";

/** Shown when URLhaus returns `no_results` so SAFE is not read as “verified clean.” */
export const URLHAUS_NO_LISTING_OBSERVATION =
  "URLhaus has no listing for this exact URL.";

export async function runThreatFeedsProvider(
  url: string,
  signal?: AbortSignal,
  scanId?: string,
): Promise<ThreatFeedsData> {
  const warnings: string[] = [];
  const observations: string[] = [];
  const matches: ThreatFeedsData["matches"] = [];
  // "https://evil.example./" opens the same site as without the dot, and
  // the feeds list it without one.
  const target = new URL(url);
  target.hostname = target.hostname.replace(/\.$/, "");
  const { href: feedUrl, hostname } = target;
  const registrableDomain = getRegistrableDomain(hostname);

  const [urlhausResult, openPhishResult, threatFoxResult, dnsblResult] =
    await Promise.allSettled([
      checkUrlhaus(feedUrl, signal),
      checkOpenPhishFeed(feedUrl),
      checkThreatFox(feedUrl, signal),
      queryDnsbls(registrableDomain),
    ]);

  const redact = [url, feedUrl, hostname, registrableDomain];
  const feedFailureMessage = (error: unknown, feed: string) => {
    const summary = `${feed} lookup failed.`;
    // The scan was cancelled or ran out of time: expected, so not logged.
    if (signal?.aborted) {
      return summary;
    }
    const message = checkFailureMessage(error, {
      correlationId: scanId,
      summary,
      logEvent: "threat_feed.lookup_failed",
      redact,
    });
    // A timeout's own message doesn't say which feed it was.
    return message.startsWith(feed) ? message : `${feed}: ${message}`;
  };

  if (urlhausResult.status === "fulfilled") {
    if (urlhausResult.value.match) {
      matches.push(urlhausResult.value.match);
    }
    if (urlhausResult.value.noListingObservation) {
      observations.push(URLHAUS_NO_LISTING_OBSERVATION);
    }
  } else {
    warnings.push(feedFailureMessage(urlhausResult.reason, "URLhaus"));
  }

  if (openPhishResult.status === "fulfilled") {
    if (openPhishResult.value) {
      matches.push(openPhishResult.value);
    }
  } else {
    warnings.push(feedFailureMessage(openPhishResult.reason, "OpenPhish"));
  }

  if (threatFoxResult.status === "fulfilled") {
    if (threatFoxResult.value.match) {
      matches.push(threatFoxResult.value.match);
    }
    if (threatFoxResult.value.warning) {
      warnings.push(threatFoxResult.value.warning);
    }
    if (threatFoxResult.value.observation) {
      observations.push(threatFoxResult.value.observation);
    }
  } else {
    warnings.push(feedFailureMessage(threatFoxResult.reason, "ThreatFox"));
  }

  if (dnsblResult.status === "fulfilled") {
    matches.push(...dnsblResult.value.matches);
    warnings.push(...dnsblResult.value.warnings);
    observations.push(...dnsblResult.value.observations);
  } else {
    warnings.push(feedFailureMessage(dnsblResult.reason, "DNSBL"));
  }

  // ThreatFox (no key, or a name it can't search) and the DNS blocklists
  // (unreachable) say they gave no answer without rejecting.
  const answered =
    urlhausResult.status === "fulfilled" ||
    openPhishResult.status === "fulfilled" ||
    (threatFoxResult.status === "fulfilled" &&
      threatFoxResult.value.warning === null &&
      threatFoxResult.value.observation === undefined) ||
    (dnsblResult.status === "fulfilled" && dnsblResult.value.answered);

  if (!answered) {
    throw new PublicError("lookup_failed", "All threat-feed lookups failed.");
  }

  // On a path-tenanted platform a host-level listing describes other
  // users' content; keep it visible but let only exact-URL evidence score.
  const scoredMatches = isSharedPlatformHost(hostname)
    ? matches.filter((match) => {
        if (match.matchType !== "host") {
          return true;
        }
        observations.push(
          `${hostname} is a shared platform, so this host-level listing is not counted against this link: ${describeFeedMatch(match)}`,
        );
        return false;
      })
    : matches;

  return {
    checkedAt: new Date().toISOString(),
    matches: scoredMatches,
    observations,
    warnings,
    ...(scoredMatches.length < matches.length
      ? { sharedPlatformListingsIgnored: true }
      : {}),
  };
}

async function checkUrlhaus(
  url: string,
  signal?: AbortSignal,
): Promise<{
  match: ThreatFeedsData["matches"][number] | null;
  noListingObservation: boolean;
}> {
  const env = getEnv();
  const response = await fetchWithTimeout(
    "https://urlhaus-api.abuse.ch/v1/url/",
    {
      method: "POST",
      signal,
      headers: {
        accept: "application/json",
        "content-type": "application/x-www-form-urlencoded",
        ...(env.URLHAUS_AUTH_KEY ? { "Auth-Key": env.URLHAUS_AUTH_KEY } : {}),
      },
      body: new URLSearchParams({ url }),
    },
  );

  if (!response.ok) {
    throw new PublicError(
      "lookup_failed",
      `URLhaus lookup failed with status ${response.status}.`,
    );
  }

  const payload = asRecord(await response.json());
  const queryStatus =
    typeof payload?.query_status === "string" ? payload.query_status : null;
  const urlStatus =
    typeof payload?.url_status === "string" ? payload.url_status : null;
  const threat = typeof payload?.threat === "string" ? payload.threat : null;
  const listedAt = parseAbuseChTimestamp(payload?.date_added);

  if (queryStatus === "ok") {
    return {
      match: {
        feed: "urlhaus" as const,
        matchedUrl: simplifyUrlForMatching(url),
        detail: urlhausUrlClause(threat, urlStatus),
        confidence: "high" as const,
        matchType: "url" as const,
        ...(listedAt ? { listedAt } : {}),
      },
      noListingObservation: false,
    };
  }

  // Exact URL unknown; check whether the host itself carries listings.
  if (queryStatus === "no_results") {
    const hostMatch = await checkUrlhausHost(url, env.URLHAUS_AUTH_KEY, signal);
    return {
      match: hostMatch,
      noListingObservation: hostMatch === null,
    };
  }

  throw urlhausRefusal();
}

/** URLhaus answers 200 to a query it won't run ("invalid_url", "invalid_host"). */
function urlhausRefusal() {
  return new PublicError("lookup_failed", "URLhaus didn't accept this lookup.");
}

async function checkUrlhausHost(
  url: string,
  authKey: string | undefined,
  signal?: AbortSignal,
): Promise<ThreatFeedsData["matches"][number] | null> {
  const hostname = new URL(url).hostname;
  // Its host lookup takes a name or an IPv4 address, never an IPv6 one.
  if (hostname.startsWith("[")) {
    return null;
  }
  const response = await fetchWithTimeout(
    "https://urlhaus-api.abuse.ch/v1/host/",
    {
      method: "POST",
      signal,
      headers: {
        accept: "application/json",
        "content-type": "application/x-www-form-urlencoded",
        ...(authKey ? { "Auth-Key": authKey } : {}),
      },
      body: new URLSearchParams({ host: hostname }),
    },
  );

  if (!response.ok) {
    throw new PublicError(
      "lookup_failed",
      `URLhaus host lookup failed with status ${response.status}.`,
    );
  }

  const payload = asRecord(await response.json());
  const queryStatus =
    typeof payload?.query_status === "string" ? payload.query_status : null;
  const urlCount =
    typeof payload?.url_count === "number"
      ? payload.url_count
      : Number(payload?.url_count ?? 0);

  if (queryStatus === "ok" && Number.isFinite(urlCount) && urlCount > 0) {
    return {
      feed: "urlhaus",
      matchedUrl: hostname,
      detail: `lists ${countOf(urlCount, "malware link")} on this host`,
      confidence: "medium",
      matchType: "host",
    };
  }

  if (queryStatus !== "ok" && queryStatus !== "no_results") {
    throw urlhausRefusal();
  }
  return null;
}

/** The `detail` clause for an exact URLhaus listing (URLhaus is malware-only). */
function urlhausUrlClause(threat: string | null, urlStatus: string | null) {
  if (threat === "malware_download") {
    return "lists this link as a malware download";
  }

  const qualifier = threat ? humanizeThreatType(threat) : urlStatus;
  return qualifier
    ? `lists this link as malware (${qualifier})`
    : "lists this link as malware";
}
