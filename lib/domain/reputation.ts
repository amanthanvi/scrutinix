import { daysSince } from "@/lib/domain/copy";
import { isElsewhereOnHost, type FeedMatch } from "@/lib/domain/feed-copy";
import type { SignalResults } from "@/lib/domain/types";

/**
 * Reputation thresholds shared by the verdict engine and the client. Kept
 * free of server-only dependencies (no `node:net`, no public-suffix list)
 * so presentation code can ask "did a reputation source confirm this?"
 * without bundling the scorer.
 */

export const VT_STALE_ANALYSIS_DAYS = 30;

export const VT_CONVICTION_ENGINES = 5;

/** ThreatFox confidence (0-100) at which a listing counts as high confidence. */
export const THREATFOX_HIGH_CONFIDENCE = 75;

/**
 * How old the VirusTotal analysis behind the verdict was at `asOf`, once it
 * is past `VT_STALE_ANALYSIS_DAYS`; null while current or undated. Pass the
 * result's own check time (`evidenceTimeOf`).
 */
export function staleVtAnalysisDays(
  signals: SignalResults,
  asOf: number,
): number | null {
  const days = daysSince(signals.virusTotal.data?.lastAnalysisDate, asOf);
  return days !== null && days > VT_STALE_ANALYSIS_DAYS ? days : null;
}

export function feedMatchWeight(match: FeedMatch): {
  score: number;
  quality: "high" | "medium" | "low";
} {
  // A listing of a different link on the site only corroborates.
  if (isElsewhereOnHost(match)) return { score: 25, quality: "medium" };

  switch (match.feed) {
    case "urlhaus":
    case "openphish":
      return { score: 55, quality: "high" };
    case "threatfox":
      // A listed link or host convicts at high confidence.
      return match.confidence === "high"
        ? { score: 55, quality: "high" }
        : { score: 40, quality: "medium" };
    case "spamhaus-dbl":
      if (match.confidence === "high") {
        return { score: 45, quality: "high" };
      }
      return match.detail.includes("abused")
        ? { score: 15, quality: "medium" }
        : { score: 25, quality: "medium" };
    case "surbl":
      return match.confidence === "high"
        ? { score: 35, quality: "high" }
        : { score: 20, quality: "medium" };
  }
}

/**
 * True when a reputation source confirmed the threat on its own. Local
 * heuristics can reach Critical too, but only this earns "known threat".
 * `asOf` is the scan's own check time (`evidenceTimeOf`).
 */
export function hasConfirmedReputationHit(
  signals: SignalResults,
  asOf: number,
): boolean {
  const gsb = signals.googleSafeBrowsing;
  if (gsb.status === "success" && (gsb.data?.matches?.length ?? 0) > 0) {
    return true;
  }

  const feeds = signals.threatFeeds;
  if (
    feeds.status === "success" &&
    (feeds.data?.matches ?? []).some(
      (match) => feedMatchWeight(match).quality === "high",
    )
  ) {
    return true;
  }

  const vt = signals.virusTotal;
  return (
    vt.status === "success" &&
    !!vt.data &&
    vt.data.malicious >= VT_CONVICTION_ENGINES &&
    staleVtAnalysisDays(signals, asOf) === null
  );
}
