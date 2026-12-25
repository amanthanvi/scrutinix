import {
  createPendingSignalResults,
  type AnalysisResult,
} from "@/lib/domain/types";

/** A Safe result whose checks and score nobody reads. */
export function buildResult(url: string, id = "scan-1"): AnalysisResult {
  return {
    id,
    url,
    verdict: "safe",
    signals: createPendingSignalResults(),
    threatInfo: null,
    metadata: {
      scanId: id,
      startedAt: "2026-07-01T00:00:00.000Z",
      completedAt: "2026-07-01T00:00:01.000Z",
      checkedAt: "2026-07-01T00:00:01.000Z",
      cacheHit: false,
      partialFailure: false,
      signalCount: 8,
      durationMs: 1_000,
    },
  };
}
