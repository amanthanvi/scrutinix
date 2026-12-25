import {
  createPendingSignalResults,
  signalNames,
  type AnalysisResult,
  type SignalResults,
  type ThreatInfo,
  type Verdict,
} from "@/lib/domain/types";

/** Every check finished, holding nothing the wording reads. */
export function settledSignals(): SignalResults {
  const signals = createPendingSignalResults();
  for (const name of signalNames) {
    signals[name] = {
      status: "success",
      data: {} as never,
      error: null,
      durationMs: 10,
    };
  }
  return signals;
}

export function buildResult(
  verdict: Verdict,
  {
    partialFailure = false,
    signals = settledSignals(),
    ...threatInfo
  }: Partial<ThreatInfo> & {
    partialFailure?: boolean;
    signals?: SignalResults;
  } = {},
): AnalysisResult {
  return {
    id: `${verdict}-scan`,
    url: "https://example.com/",
    verdict,
    signals,
    threatInfo: {
      verdict,
      confidence: 0.9,
      confidenceLabel: "high",
      confidenceReasons: [],
      hasPositiveEvidence: false,
      score: 0,
      summary: "",
      categories: [],
      reasons: [],
      recommendations: [],
      limitations: [],
      ...threatInfo,
    },
    metadata: {
      scanId: `${verdict}-scan`,
      startedAt: "2026-10-06T00:00:00.000Z",
      completedAt: "2026-10-06T00:00:01.000Z",
      cacheHit: false,
      partialFailure,
      signalCount: 8,
      durationMs: 1_000,
    },
  };
}
