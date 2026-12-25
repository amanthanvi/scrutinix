import { capitalize, countOf, formatList } from "@/lib/domain/copy";
import { staleVtAnalysisDays } from "@/lib/domain/reputation";
import {
  signalLabels,
  signalNames,
  type SignalName,
  type SignalResults,
} from "@/lib/domain/types";

/**
 * The single source of truth for "some checks were limited". The verdict
 * engine's summary and recommendations ask whether this list is empty; the
 * coverage caveat beside the verdict words each entry. So whenever the
 * summary says checks were limited, the caveat names them, and a summary
 * never claims a limit no caveat can name.
 */

export type LimitedCheckKind =
  | "failed"
  | "partial"
  | "unverified-certificate"
  | "certificate-unavailable"
  | "unreachable"
  | "registration-unavailable"
  | "stale-analysis"
  | "not-applicable";

export interface LimitedCheck {
  signal: SignalName;
  kind: LimitedCheckKind;
  /** VirusTotal analysis age, for `stale-analysis` only. */
  ageDays?: number;
}

/** `asOf` ages VirusTotal's analysis (see `evidenceTimeOf`). */
export function getLimitedChecks(
  signals: SignalResults,
  asOf: number,
): LimitedCheck[] {
  const checks: LimitedCheck[] = [];

  for (const name of signalNames) {
    const signal = signals[name];
    if (signal.status === "error") {
      checks.push({ signal: name, kind: "failed" });
      continue;
    }
    if (signal.status === "skipped") {
      checks.push({ signal: name, kind: "not-applicable" });
      continue;
    }
    if (signal.status !== "success" || !signal.data) {
      continue;
    }

    const data = signal.data as Record<string, unknown>;
    if (Array.isArray(data.warnings) && data.warnings.length > 0) {
      checks.push({ signal: name, kind: "partial" });
    } else if (name === "ssl" && data.validationState === "warning") {
      checks.push({ signal: name, kind: "unverified-certificate" });
    } else if (name === "ssl" && data.available === false && !data.noHttps) {
      checks.push({ signal: name, kind: "certificate-unavailable" });
    } else if (name === "redirectChain" && data.reachable === false) {
      checks.push({ signal: name, kind: "unreachable" });
    } else if (name === "whois" && data.available === false) {
      checks.push({ signal: name, kind: "registration-unavailable" });
    }
  }

  // Only a successful check has an analysis date, so a stale analysis never
  // doubles up with "VirusTotal didn't finish".
  const ageDays = staleVtAnalysisDays(signals, asOf);
  if (ageDays !== null) {
    checks.push({ signal: "virusTotal", kind: "stale-analysis", ageDays });
  }

  return checks;
}

/**
 * One sentence naming the limited checks, e.g. "VirusTotal didn't finish;
 * TLS Certificate couldn't be fully verified." Null for an empty list.
 */
export function describeLimitedChecks(
  checks: readonly LimitedCheck[],
): string | null {
  const labelsOf = (kind: LimitedCheckKind) =>
    checks
      .filter((check) => check.kind === kind)
      .map((check) => signalLabels[check.signal]);

  const parts: string[] = [];
  for (const [kind, predicate] of [
    ["failed", "didn't finish"],
    ["partial", "only partly finished"],
    ["unverified-certificate", "couldn't be fully verified"],
    ["certificate-unavailable", "couldn't be checked"],
    ["unreachable", "couldn't reach the site"],
    ["registration-unavailable", "couldn't be looked up"],
  ] as const) {
    const labels = labelsOf(kind);
    if (labels.length > 0) {
      parts.push(`${formatList(labels)} ${predicate}`);
    }
  }
  const stale = checks.find((check) => check.kind === "stale-analysis");
  if (stale?.ageDays !== undefined) {
    parts.push(`VirusTotal's analysis is ${countOf(stale.ageDays, "day")} old`);
  }
  const notApplicable = labelsOf("not-applicable");
  if (notApplicable.length > 0) {
    parts.push(
      `${formatList(notApplicable)} ${notApplicable.length === 1 ? "doesn't" : "don't"} apply to this link`,
    );
  }

  return parts.length > 0 ? `${capitalize(parts.join("; "))}.` : null;
}
