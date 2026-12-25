import { feedMatchWeight } from "@/lib/domain/reputation";
import type {
  SignalName,
  SignalPayloadMap,
  SignalResult,
} from "@/lib/domain/types";

/**
 * Shared by the verdict engine and the Summary, so the copy can never
 * disagree with the score. Ages are in days.
 */
export const YOUNG_DOMAIN_DAYS = 180;
export const NEW_DOMAIN_DAYS = 30;
export const LONG_REDIRECT_CHAIN_HOPS = 3;
export const MANY_FRAMES = 3;
export const OBFUSCATION_HINTS = 2;
export const FRESH_CERTIFICATE_DAYS = 7;

/**
 * The statuses the redirect probe follows. A hop with one of these and a
 * Location redirected; when the chain's last hop still does, the probe
 * stopped there (a non-web or unreadable address) and the chain is not
 * finished, though the host answered.
 */
export const REDIRECT_STATUSES: ReadonlySet<number> = new Set([
  301, 302, 303, 307, 308,
]);

/**
 * Both URLs are absolute. Reloading the inspected page adds no destination,
 * and a #fragment only names a place in it.
 */
export function pageForward(data: SignalPayloadMap["redirectChain"]) {
  const target = data.content?.metaRefreshTarget;
  const pageOf = (url: string) => url.split("#", 1)[0];
  return target && pageOf(target) !== pageOf(data.finalUrl) ? target : null;
}

/** A browser would continue beyond the response the scanner inspected. */
export function hasUnfollowedRedirect(data: SignalPayloadMap["redirectChain"]) {
  const last = data.hops?.at(-1);
  return Boolean(
    (last?.location && REDIRECT_STATUSES.has(last.status)) || pageForward(data),
  );
}

export const severities = [
  "clear",
  "neutral",
  "suspicious",
  "malicious",
  "error",
  "pending",
  "skipped",
] as const;

export type Severity = (typeof severities)[number];

/**
 * Per-signal severity. "clear" means "this source found nothing" - it is
 * not a safety claim, so it renders neutral gray; green belongs only to a
 * Safe verdict. "neutral" means the check finished with a caveat (partial
 * coverage, nothing to inspect).
 *
 * Pass `scored` (from `getScoredSignals`) so a check that added score to
 * the verdict reads as a warning even when its own thresholds are quiet.
 */
export function getSignalSeverity(
  status: SignalResult<unknown>["status"],
  data: SignalPayloadMap[SignalName] | null,
  name: SignalName,
  scored = false,
): Severity {
  const severity = getBaseSeverity(status, data, name);
  return scored && (severity === "clear" || severity === "neutral")
    ? "suspicious"
    : severity;
}

function getBaseSeverity(
  status: SignalResult<unknown>["status"],
  data: SignalPayloadMap[SignalName] | null,
  name: SignalName,
): Severity {
  if (status !== "success") return status;
  if (!data) return "pending";
  return (payloadSeverity[name] as (data: unknown) => Severity)(data);
}

const payloadSeverity: {
  [N in SignalName]: (data: SignalPayloadMap[N]) => Severity;
} = {
  virusTotal: ({ malicious, suspicious }) => {
    if (malicious > 3) return "malicious";
    return malicious > 0 || suspicious > 0 ? "suspicious" : "clear";
  },
  googleSafeBrowsing: ({ matches }) =>
    matches.length > 0 ? "malicious" : "clear",
  threatFeeds: ({ matches, warnings }) => {
    if (matches.length === 0) return warnings.length > 0 ? "neutral" : "clear";
    // Flagged only for a listing the engine treats as the feed vouching for
    // this link (exact link, or high confidence). A listing of other links
    // on the site, or a weaker one, corroborates: a warning sign.
    return matches.some((match) => feedMatchWeight(match).quality === "high")
      ? "malicious"
      : "suspicious";
  },
  mlEnsemble: ({ consensusLabel, warnings }) => {
    if (consensusLabel === "malicious") return "malicious";
    if (consensusLabel === "risky") return "suspicious";
    return warnings.length > 0 ? "neutral" : "clear";
  },
  ssl: ({ noHttps, available, validationState }) => {
    // A plain-HTTP link that never reaches HTTPS has no certificate.
    if (noHttps) return "skipped";
    if (!available || validationState === "warning") return "neutral";
    return validationState === "invalid" || validationState === "untrusted"
      ? "suspicious"
      : "clear";
  },
  whois: ({ available, ageDays }) => {
    if (!available) return "neutral";
    return ageDays !== null && ageDays < YOUNG_DOMAIN_DAYS
      ? "suspicious"
      : "clear";
  },
  dns: ({ anomalies, subjectType, observations }) => {
    if (anomalies.length > 0) return "suspicious";
    // An IP address always carries notes: that zone records don't apply, and
    // what reverse DNS said. Neither is something the check missed.
    if (subjectType === "ip") return "clear";
    return observations.length > 0 ? "neutral" : "clear";
  },
  redirectChain: (data) => {
    if (!data.reachable) return "neutral";
    if (data.totalHops >= LONG_REDIRECT_CHAIN_HOPS) return "suspicious";
    return hasUnfollowedRedirect(data) ? "neutral" : "clear";
  },
};
