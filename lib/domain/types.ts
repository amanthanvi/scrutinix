export type {
  AnalysisResult,
  AnalyzeEvent,
  ApiError,
  BatchEvent,
  ClassificationFinding,
  DNSData,
  GoogleSafeBrowsingData,
  HistoryEntry,
  HostingNetwork,
  MLSignalData,
  PageContentFindings,
  RedirectData,
  ScanMetadata,
  SharedSnapshot,
  SignalPayloadMap,
  SignalResult,
  SignalResults,
  SignalSignature,
  SSLData,
  ThreatFeedsData,
  ThreatInfo,
  Verdict,
  VerdictBasis,
  VirusTotalData,
  WhoisData,
} from "@/lib/domain/schemas";

import type { SignalResult, SignalResults } from "@/lib/domain/schemas";

// The page draws the strip before it needs to load the result validators.
export const signalNames = [
  "virusTotal",
  "mlEnsemble",
  "googleSafeBrowsing",
  "threatFeeds",
  "ssl",
  "whois",
  "dns",
  "redirectChain",
] as const;

export type SignalName = (typeof signalNames)[number];

export const SIGNAL_COUNT = signalNames.length;

/** What the sanitizer writes for a check a stored record never had. */
export const MISSING_SIGNAL_DATA =
  "Signal data was missing from the stored result.";

export const signalLabels: Record<SignalName, string> = {
  virusTotal: "VirusTotal",
  mlEnsemble: "Link Pattern Model",
  googleSafeBrowsing: "Google Safe Browsing",
  threatFeeds: "Threat Feeds",
  ssl: "TLS Certificate",
  whois: "Domain Registration",
  dns: "DNS Profile",
  redirectChain: "Redirect Chain",
};

export function createPendingSignalResults(): SignalResults {
  const results = {} as Record<SignalName, SignalResult<unknown>>;
  for (const name of signalNames) {
    results[name] = createPendingSignalResult();
  }
  return results as SignalResults;
}

function createPendingSignalResult<T>(): SignalResult<T> {
  return {
    status: "pending",
    data: null,
    error: null,
    durationMs: 0,
  };
}
