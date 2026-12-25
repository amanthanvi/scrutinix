import { after } from "next/server";

import { getEnv } from "@/lib/config/env";
import { CHECK_FAILURE } from "@/lib/domain/copy";
import { buildThreatAssessment } from "@/lib/domain/verdict";
import { evidenceTimeOf } from "@/lib/domain/verdict-basis";
import type { NormalizedUrl } from "@/lib/domain/url";
import {
  createPendingSignalResults,
  signalNames,
  type AnalysisResult,
  type RedirectData,
  type SignalName,
  type SignalResult,
  type SignalResults,
} from "@/lib/domain/types";
import { analysisCache, FULL_RESULT_TTL_MS } from "@/lib/server/cache";
import {
  checkFailureMessage,
  type CheckFailureOptions,
} from "@/lib/server/client-error";
import { hashUrlForLogs, logInfo } from "@/lib/server/logger";
import { runGoogleSafeBrowsingProvider } from "@/lib/server/providers/google-safe-browsing";
import { runMlEnsembleProvider } from "@/lib/server/providers/ml-ensemble";
import { runThreatFeedsProvider } from "@/lib/server/providers/threat-feeds";
import { runVirusTotalProvider } from "@/lib/server/providers/virustotal";
import { SignalSkipError } from "@/lib/server/signal-error";
import {
  getFixtureSignalProviders,
  type SignalProviderTable,
} from "@/lib/server/test-fixtures";
import { runDnsSignal } from "@/lib/server/signals/dns";
import { runRedirectSignal } from "@/lib/server/signals/redirect-chain";
import { runSslSignal } from "@/lib/server/signals/ssl";
import { runWhoisSignal } from "@/lib/server/signals/whois";

/** Wall-clock budget for one scan; routes wire it into the AbortSignal. */
export const SCAN_BUDGET_MS = 60_000;

const ABORTED_SIGNAL_MESSAGE =
  "The scan was cancelled or exceeded its time budget.";

type SignalListener = (payload: {
  name: SignalName;
  result: SignalResults[SignalName];
}) => void;

interface AnalyzeOptions {
  onSignal?: SignalListener;
  /** Fired once after the cache decision, before any signal_result events. */
  onScanReady?: (cached: boolean) => void;
  scanId?: string;
  startedAt?: string;
  /** Aborts in-flight provider work (client disconnect or budget expiry). */
  signal?: AbortSignal;
}

export async function runAnalysis(
  target: NormalizedUrl,
  options: AnalyzeOptions = {},
): Promise<AnalysisResult> {
  const env = getEnv();
  const startedAt = options.startedAt ?? new Date().toISOString();
  const scanId = options.scanId ?? crypto.randomUUID();
  const normalizedUrl = target.normalizedUrl;
  // Never lowercase the key: /AdminPanel and /adminpanel are different pages.
  const cached = await analysisCache.get(normalizedUrl);
  const signal = options.signal;

  options.onScanReady?.(Boolean(cached));

  if (cached) {
    const completedAt = new Date().toISOString();
    // The evidence is as old as the scan that gathered it; completedAt
    // and durationMs describe this request.
    const checkedAt = cached.metadata.checkedAt || cached.metadata.completedAt;
    const cachedResult = {
      ...cached,
      // Re-derive the verdict from the cached signals so results cached by
      // an older release get current copy and `scoredSignals` (the checks
      // the strip and rows mark). The engine is pure, so this is cheap. Its
      // ages count from the original check, as the basis, caveat, and
      // Summary do, so a hit reads exactly as the scan it repeats.
      ...buildThreatAssessment(
        cached.signals,
        evidenceTimeOf({ checkedAt }) ?? Date.now(),
      ),
      id: scanId,
      metadata: {
        ...cached.metadata,
        scanId,
        cacheHit: true,
        startedAt,
        completedAt,
        checkedAt,
        durationMs:
          new Date(completedAt).getTime() - new Date(startedAt).getTime(),
      },
    } satisfies AnalysisResult;

    for (const name of signalNames) {
      options.onSignal?.({ name, result: cachedResult.signals[name] });
    }

    return cachedResult;
  }

  const signals: SignalResults = createPendingSignalResults();
  // One redirect-chain run per scan: the TLS check of a plain-HTTP link
  // reads the certificate where this chain first reaches HTTPS.
  let redirectRun: Promise<RedirectData> | undefined;
  const redirects = () =>
    (redirectRun ??= runRedirectSignal(normalizedUrl, signal, scanId));
  // E2E fixture mode (SCRUTINIX_TEST_FIXTURES=1) swaps the real providers
  // for deterministic offline data; see lib/server/test-fixtures.ts.
  const providers: SignalProviderTable = getFixtureSignalProviders(target) ?? {
    virusTotal: () => runVirusTotalProvider(normalizedUrl, signal),
    mlEnsemble: () => runMlEnsembleProvider(normalizedUrl, scanId),
    googleSafeBrowsing: () =>
      runGoogleSafeBrowsingProvider(normalizedUrl, signal),
    threatFeeds: () => runThreatFeedsProvider(normalizedUrl, signal, scanId),
    ssl: () => runSslSignal(normalizedUrl, signal, scanId, redirects),
    whois: () => runWhoisSignal(normalizedUrl, signal),
    dns: () => runDnsSignal(normalizedUrl, signal),
    redirectChain: redirects,
  };
  const run = async <Name extends SignalName>(name: Name) => {
    const result = (await settleSignal(name, providers[name], signal, {
      correlationId: scanId,
      redact: [normalizedUrl, target.hostname],
    })) as SignalResults[Name];
    signals[name] = result;
    options.onSignal?.({ name, result });
  };
  await Promise.all(signalNames.map((name) => run(name)));

  const completedAt = new Date().toISOString();
  // Judged as of the check time it is stored with (`checkedAt`).
  const { verdict, threatInfo } = buildThreatAssessment(
    signals,
    Date.parse(completedAt),
  );
  const partialFailure = hasPartialFailure(signals);

  const result: AnalysisResult = {
    id: scanId,
    url: normalizedUrl,
    verdict,
    signals,
    threatInfo,
    metadata: {
      scanId,
      startedAt,
      completedAt,
      checkedAt: completedAt,
      cacheHit: false,
      partialFailure,
      signalCount: signalNames.length,
      durationMs:
        new Date(completedAt).getTime() - new Date(startedAt).getTime(),
    },
  };

  // Reuse only complete scans. A retry after a provider outage must be able to
  // collect recovered evidence instead of replaying a degraded verdict.
  if (
    verdict !== "error" &&
    !result.metadata.partialFailure &&
    !signal?.aborted
  ) {
    // set() updates the local cache synchronously. Start the bounded Redis
    // write now and let Next keep it alive without holding up the verdict
    // or the next URL in a batch.
    const write = analysisCache.set(normalizedUrl, result, FULL_RESULT_TTL_MS);
    try {
      after(write);
    } catch {
      // Standalone callers and adapters without waitUntil have no request
      // lifetime to extend.
      await write;
    }
  }

  logInfo("scan.completed", {
    urlHash: hashUrlForLogs(normalizedUrl),
    scanId,
    verdict,
    cacheHit: false,
    partialFailure: result.metadata.partialFailure,
    configuredProviders: {
      virusTotal: Boolean(env.VIRUSTOTAL_API_KEY),
      googleSafeBrowsing: Boolean(env.GOOGLE_SAFE_BROWSING_API_KEY),
      abuseCh: Boolean(env.URLHAUS_AUTH_KEY),
    },
  });

  return result;
}

function hasPartialFailure(signals: SignalResults): boolean {
  // Composite signals return useful fallback data when only part of their
  // coverage fails. Their warnings represent that lost coverage; ordinary
  // threat-feed notes are kept separately in `observations`.
  return (
    Object.values(signals).some((result) => result.status === "error") ||
    Boolean(signals.mlEnsemble.data?.warnings.length) ||
    Boolean(signals.threatFeeds.data?.warnings.length) ||
    Boolean(signals.dns.data?.warnings?.length) ||
    Boolean(signals.redirectChain.data?.terminalError) ||
    Boolean(signals.ssl.data?.probeFailed)
  );
}

/** Runs one check; a skip or a failure becomes its result, never a throw. */
async function settleSignal<Data>(
  name: SignalName,
  provider: () => Promise<Data>,
  signal: AbortSignal | undefined,
  failureLog: Pick<CheckFailureOptions, "correlationId" | "redact">,
): Promise<SignalResult<Data>> {
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);

  try {
    const data = await provider();
    return { status: "success", data, error: null, durationMs: elapsed() };
  } catch (error) {
    if (error instanceof SignalSkipError) {
      return {
        status: "skipped",
        data: null,
        error: error.message,
        durationMs: elapsed(),
      };
    }

    // Cancellation is expected. The abort reason itself can be an internal
    // error object, so the client only sees the fixed budget message. An
    // internal failure is logged under the scan id; the result shows that
    // reference once, so the row keeps a plain sentence.
    const message = signal?.aborted
      ? ABORTED_SIGNAL_MESSAGE
      : checkFailureMessage(error, {
          ...failureLog,
          summary: CHECK_FAILURE,
          logEvent: "signal.failed",
          logFields: { signal: name },
        });
    return {
      status: "error",
      data: null,
      error: message,
      durationMs: elapsed(),
    };
  }
}
