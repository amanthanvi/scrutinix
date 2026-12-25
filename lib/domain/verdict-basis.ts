import { hasUnfollowedRedirect } from "@/lib/domain/signal-severity";
import { hasConfirmedReputationHit } from "@/lib/domain/reputation";
import type {
  ScanMetadata,
  SignalResults,
  ThreatInfo,
  VerdictBasis,
} from "@/lib/domain/types";

/**
 * The four facts the instruction is worded from (`verdictBasisSchema`), so a
 * result and its signed share read the same. Missing evidence never
 * reassures: no threatInfo is low confidence and not clean, and no signals
 * is not confirmed.
 */
export function getVerdictBasis(result: {
  threatInfo?: Pick<
    ThreatInfo,
    "confidenceLabel" | "hasPositiveEvidence"
  > | null;
  metadata?:
    | (Pick<ScanMetadata, "partialFailure"> &
        Partial<Pick<ScanMetadata, "checkedAt" | "completedAt">>)
    | null;
  signals?: SignalResults | null;
}): VerdictBasis {
  const threatInfo = result.threatInfo;
  const chain = result.signals?.redirectChain.data;
  return {
    confidence: threatInfo?.confidenceLabel ?? "low",
    clean: Boolean(threatInfo && !threatInfo.hasPositiveEvidence),
    // A successful HTTP response can still send the browser somewhere
    // unchecked. Keep the advice provisional in the report and its share.
    partial: Boolean(
      result.metadata?.partialFailure ||
      (chain && hasUnfollowedRedirect(chain)),
    ),
    confirmed: result.signals
      ? hasConfirmedReputationHit(
          result.signals,
          evidenceTimeOf(result.metadata ?? {}) ?? Date.now(),
        )
      : false,
  };
}

/**
 * When a result's evidence was gathered: `checkedAt` (a cache hit keeps
 * the original scan's), else `completedAt`. A reopened result's ages count
 * from here, never from when it is reopened, so a certificate "issued 2
 * hours ago" stays beside the domain "registered 3 days ago" it was
 * checked with, and a VirusTotal analysis is as current as it was then.
 */
export function evidenceTimeOf(metadata: {
  checkedAt?: string;
  completedAt?: string;
}): number | undefined {
  for (const value of [metadata.checkedAt, metadata.completedAt]) {
    const time = value ? Date.parse(value) : Number.NaN;
    if (Number.isFinite(time)) return time;
  }
  return undefined;
}
