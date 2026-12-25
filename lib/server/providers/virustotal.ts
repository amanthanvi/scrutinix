import { Buffer } from "node:buffer";
import { setTimeout as sleep } from "node:timers/promises";

import { getEnv } from "@/lib/config/env";
import { PublicError } from "@/lib/domain/public-error";
import { virusTotalDataSchema } from "@/lib/domain/schemas";
import type { VirusTotalData } from "@/lib/domain/types";
import {
  asRecord,
  assertOk,
  fetchWithTimeout,
  withTimeout,
} from "@/lib/server/http";

const API_BASE = "https://www.virustotal.com/api/v3";

/** Per-request ceiling; VT URL analyses often exceed fetchWithTimeout's 8 s. */
const VT_FETCH_TIMEOUT_MS = 25_000;
/**
 * Wall-clock cap for the entire provider (report lookup, 429 retry sleeps,
 * submit + polling). Without it, Retry-After sleeps alone could hold a scan
 * open for minutes.
 */
const VT_PROVIDER_BUDGET_MS = 45_000;
const VT_POLL_BASE_DELAY_MS = 2_000;
const VT_429_MAX_RETRIES = 3;

interface VtRequestContext {
  signal?: AbortSignal;
  deadline: number;
}

/** Parse Retry-After as seconds (number) or HTTP-date; returns delay in ms. */
function parseRetryAfterDelayMs(header: string | null): number | null {
  if (!header) {
    return null;
  }

  const asSeconds = Number(header);
  if (Number.isFinite(asSeconds) && asSeconds >= 0) {
    return asSeconds * 1000;
  }

  const when = Date.parse(header);
  return Number.isNaN(when) ? null : Math.max(0, when - Date.now());
}

async function virusTotalFetch(
  url: string,
  apiKey: string,
  context: VtRequestContext,
  init: RequestInit = {},
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("x-apikey", apiKey);

  for (let attempt = 0; ; attempt += 1) {
    const response = await fetchWithTimeout(
      url,
      { ...init, headers, signal: context.signal },
      Math.min(VT_FETCH_TIMEOUT_MS, remainingBudget(context)),
    );

    if (response.status !== 429 || attempt === VT_429_MAX_RETRIES) {
      return response;
    }

    const delay =
      parseRetryAfterDelayMs(response.headers.get("retry-after")) ??
      (attempt + 1) * 2_000;

    // Never sleep past the provider deadline; return the 429 instead.
    if (delay >= remainingBudget(context)) {
      return response;
    }
    await sleep(delay, undefined, { signal: context.signal });
  }
}

function remainingBudget(context: VtRequestContext) {
  return Math.max(1, context.deadline - Date.now());
}

export async function runVirusTotalProvider(
  url: string,
  signal?: AbortSignal,
): Promise<VirusTotalData> {
  const env = getEnv();
  const apiKey = env.VIRUSTOTAL_API_KEY;

  if (!apiKey) {
    throw new PublicError(
      "not_configured",
      "VirusTotal API key is not configured.",
    );
  }

  const context: VtRequestContext = {
    signal,
    deadline: Date.now() + VT_PROVIDER_BUDGET_MS,
  };

  const urlId = Buffer.from(url).toString("base64url");
  const reportResponse = await virusTotalFetch(
    `${API_BASE}/urls/${urlId}`,
    apiKey,
    context,
  );

  if (reportResponse.status !== 404) {
    assertOk(reportResponse, "VirusTotal lookup");
    // Keep successful report lookups to one request. Optional /domains
    // enrichment can otherwise consume half the 4/min free-tier budget and
    // crowd out primary URL coverage during cold batch scans.
    const attributes = readAttributes(await reportResponse.json());
    const analyzedAt = attributes?.last_analysis_date;
    return toVirusTotalData(
      urlId,
      attributes?.last_analysis_stats,
      attributes?.last_analysis_results,
      typeof analyzedAt === "number" && analyzedAt
        ? new Date(analyzedAt * 1000).toISOString()
        : null,
    );
  }

  return withTimeout(
    submitAndPollAnalysis(url, urlId, apiKey, context),
    remainingBudget(context),
    "VirusTotal submit/poll",
  );
}

async function submitAndPollAnalysis(
  url: string,
  urlId: string,
  apiKey: string,
  context: VtRequestContext,
): Promise<VirusTotalData> {
  const submitResponse = await virusTotalFetch(
    `${API_BASE}/urls`,
    apiKey,
    context,
    {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ url }),
    },
  );

  if (!submitResponse.ok) {
    throw new PublicError(
      "lookup_failed",
      // 400: VirusTotal refused the address itself (a name that can't
      // exist, such as .invalid); said plainly, not as a status code.
      submitResponse.status === 400
        ? "VirusTotal doesn't accept this address for analysis."
        : `VirusTotal submission failed with status ${submitResponse.status}.`,
    );
  }

  const submitPayload = asRecord(await submitResponse.json());
  const analysisId = asRecord(submitPayload?.data)?.id;
  if (typeof analysisId !== "string" || !analysisId) {
    throw new PublicError(
      "lookup_failed",
      "VirusTotal submission did not return an analysis id.",
    );
  }

  for (
    let delay = VT_POLL_BASE_DELAY_MS;
    delay < remainingBudget(context);
    delay += VT_POLL_BASE_DELAY_MS
  ) {
    await sleep(delay, undefined, { signal: context.signal });

    const analysisResponse = await virusTotalFetch(
      `${API_BASE}/analyses/${analysisId}`,
      apiKey,
      context,
    );
    assertOk(analysisResponse, "VirusTotal analysis polling");

    const attributes = readAttributes(await analysisResponse.json());
    if (attributes?.status === "completed") {
      return toVirusTotalData(
        urlId,
        attributes.stats,
        attributes.results,
        // A freshly-completed analysis is by definition current.
        new Date().toISOString(),
      );
    }
  }

  throw new PublicError(
    "lookup_failed",
    "VirusTotal analysis did not complete before the timeout budget.",
  );
}

function readAttributes(payload: unknown) {
  return asRecord(asRecord(asRecord(payload)?.data)?.attributes);
}

function toVirusTotalData(
  urlId: string,
  stats: unknown,
  engines: unknown,
  lastAnalysisDate: string | null,
): VirusTotalData {
  const data = virusTotalDataSchema.parse({
    ...asRecord(stats),
    // Minus engines that found nothing: the counts already cover them, and
    // a fresh analysis lists every engine (~90), which would ride along in
    // every stream, cache entry, and history record.
    results: Object.entries(asRecord(engines) ?? {}).flatMap(
      ([engine, value]) => {
        const entry = asRecord(value);
        return entry && entry.category !== "undetected"
          ? [{ ...entry, engine }]
          : [];
      },
    ),
    permalink: `https://www.virustotal.com/gui/url/${urlId}`,
    lastAnalysisDate,
  });

  // A report no engine has answered yet (a link still queued after we
  // submitted it) holds zero counts, which would read as "No engines flagged
  // this link." It is an unfinished check, not a clean one.
  if (
    data.malicious + data.suspicious + data.harmless + data.undetected ===
    0
  ) {
    throw new PublicError(
      "lookup_failed",
      "VirusTotal hasn't finished analyzing this link yet.",
    );
  }
  return data;
}
