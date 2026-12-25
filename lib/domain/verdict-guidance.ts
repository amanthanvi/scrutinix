import { hostOf } from "@/lib/domain/url";
import {
  REDIRECT_STATUSES,
  hasUnfollowedRedirect,
  pageForward,
} from "@/lib/domain/signal-severity";
import { capitalize } from "@/lib/domain/copy";
import { describeLimitedChecks, getLimitedChecks } from "@/lib/domain/coverage";
import { scoreBand } from "@/lib/domain/score-bands";
import type {
  AnalysisResult,
  SharedSnapshot,
  Verdict,
  VerdictBasis,
} from "@/lib/domain/types";
import { isLegacySignalRecord } from "@/lib/domain/signal-signature";
import { evidenceTimeOf, getVerdictBasis } from "@/lib/domain/verdict-basis";

/**
 * Pure presentation logic for a finished verdict: the one-line instruction,
 * whether a score is meaningful, the screen-reader announcement, and the
 * coverage caveat. Components render these strings; they never compose
 * verdict copy themselves.
 */

type GuidanceInput = Pick<AnalysisResult, "verdict" | "threatInfo"> &
  Pick<Parameters<typeof getVerdictBasis>[0], "metadata" | "signals"> & {
    /** When present, the announcement names the host it is about. */
    url?: string | null;
    /**
     * A domain the link spells out but does not belong to
     * (`LinkAnatomy.impersonates`). Presentation only: the stored verdict and
     * score never change.
     */
    impersonates?: string | null;
    /**
     * The link parser failed to load, so whether the address imitates
     * another site is unknown. Presentation only, like `impersonates`.
     */
    addressUnchecked?: boolean;
    /**
     * The link's registered domain (`LinkAnatomy.registeredDomain`). Channels
     * with no anatomy line (the live region) append the ownership sentence.
     */
    registeredDomain?: string | null;
    /** A different domain explicitly expected for this scan. Tab-local only. */
    mismatch?: string | null;
    /**
     * A verified shared snapshot's signed basis, standing in for the
     * evidence a snapshot doesn't carry. A result's is read from the result.
     */
    basis?: VerdictBasis | null;
  };

function basisOf(
  result: Pick<GuidanceInput, "threatInfo" | "metadata" | "signals" | "basis">,
): VerdictBasis {
  return result.basis ?? getVerdictBasis(result);
}

export interface VerdictGuidance {
  /** What the person should do, shown directly under the verdict word. */
  imperative: string;
  /** False when a number would imply a check that never happened. */
  showScore: boolean;
  /** The band's colour: never a reassuring one while the words warn. */
  tone: Verdict;
  /** Takes the place of a "High confidence" that would endorse the address. */
  confidenceNote: string | null;
}

/** A Safe verdict on a link that spells out another site's domain. */
export function isLookAlikeSafe(
  result: Pick<GuidanceInput, "verdict" | "impersonates">,
): boolean {
  return result.verdict === "safe" && Boolean(result.impersonates);
}

const DIFFERENT_SITE = "Different site";
export function expectedSiteNote(site: string) {
  return `You expected ${site}.`;
}

export const LOOK_ALIKE_WORD = "Look-alike";

/** An actual look-alike outranks it. */
export function isUncheckedSafe(
  result: Pick<GuidanceInput, "verdict" | "impersonates" | "addressUnchecked">,
): boolean {
  return (
    result.verdict === "safe" &&
    !result.impersonates &&
    Boolean(result.addressUnchecked)
  );
}

export const UNCONFIRMED_WORD = "Unconfirmed";

/** Holds a Safe band's place until the address check settles. */
export const ADDRESS_CHECK_PENDING = "Checking the link's address";

/**
 * The verdict word people see: the verdict, except that a Safe look-alike
 * is shown as "Look-alike" on the band, in history and batch rows, in the
 * live announcement, and on share cards. No check flagged it, so "Safe"
 * would reassure while the instruction warns; the stored verdict and score
 * are unchanged and stated in the details (`getUnderlyingVerdictNote`).
 * A Safe link whose address couldn't be checked reads "Unconfirmed" on
 * the same surfaces, for the same reason.
 */
export function verdictWord(
  result: Pick<
    GuidanceInput,
    "verdict" | "impersonates" | "addressUnchecked" | "mismatch"
  >,
): string {
  if (isLookAlikeSafe(result)) return LOOK_ALIKE_WORD;
  if (isUncheckedSafe(result)) return UNCONFIRMED_WORD;
  if (result.verdict === "safe" && result.mismatch) return DIFFERENT_SITE;
  return capitalize(result.verdict);
}

/**
 * What a share preview leads with: the verdict word (`verdictWord`); a
 * Safe look-alike's page title names the imitated site, since many chat
 * clients show only the title and image.
 */
export function shareHeadline(
  result: Pick<GuidanceInput, "verdict" | "impersonates">,
): string {
  if (isLookAlikeSafe(result)) {
    return `${LOOK_ALIKE_WORD} of ${result.impersonates}`;
  }
  return verdictWord(result);
}

/**
 * Where a Safe verdict's own word and score live when its band doesn't show
 * them: "No check flagged it: on their own, the checks scored it Safe, 4 out
 * of 100." It says nothing was flagged only when the engine scored nothing.
 */
export function getUnderlyingVerdictNote(result: GuidanceInput): string | null {
  if (result.verdict !== "safe" || getVerdictGuidance(result).showScore) {
    return null;
  }
  const score = result.threatInfo
    ? `, ${result.threatInfo.score} out of 100`
    : "";
  const scored = `the checks scored it Safe${score}.`;
  return basisOf(result).clean
    ? `No check flagged it: on their own, ${scored}`
    : `On their own, ${scored}`;
}

/**
 * The one sentence that states a look-alike's real owner: "This link
 * belongs to secure-login.xyz, not paypal.com." Every surface that states
 * the fact (anatomy, live region, share description, share card) uses it.
 */
export function ownershipSentence(
  registeredDomain: string,
  impersonates: string,
): string {
  return `This link belongs to ${registeredDomain}, not ${impersonates}.`;
}

/** A Safe verdict we cannot fully stand behind. */
function isProvisionalSafe(result: GuidanceInput): boolean {
  if (result.verdict !== "safe") {
    return false;
  }

  const basis = basisOf(result);
  return basis.confidence !== "high" || !basis.clean || basis.partial;
}

export function getVerdictGuidance(result: GuidanceInput): VerdictGuidance {
  return {
    tone: result.verdict,
    confidenceNote: null,
    ...getInstruction(result),
  };
}

/**
 * Every instruction a band can give. While a scan runs the band holds the
 * room the longest of them takes (`bandSays`), so whichever lands never
 * moves the page.
 */
const IMPERATIVE = {
  knownThreat: "Don't open this link — it's a known threat.",
  dontOpen: "Don't open this link.",
  noPayment: "Don't sign in or enter payment details here.",
  lookAlike: "Don't sign in or enter details here.",
  unchecked: "Check the link's address before you open it.",
  provisionalSafe: "Probably safe — still check who sent it.",
  safe: "Looks safe to open.",
  unknown: "We couldn't check this link — treat it as unsafe.",
  error: "The scan failed — try again.",
} as const;

/** Every note that can take the place of a band's confidence label. */
const CONFIDENCE_NOTE = {
  mismatch: "The checks rated it Safe. Your comparison stays in this tab.",
  lookAlike: "No check flagged it, but the name is misleading.",
  lookAlikeMinor:
    "The checks found nothing serious, but the name is misleading.",
  unchecked: "We couldn't check whether this address imitates another site.",
} as const;

function getInstruction(
  result: GuidanceInput,
): Pick<VerdictGuidance, "imperative" | "showScore"> &
  Partial<Pick<VerdictGuidance, "tone" | "confidenceNote">> {
  switch (result.verdict) {
    case "critical":
      // Critical can come from local heuristics alone; "known threat" is
      // only true when a reputation source confirmed it.
      return {
        imperative: basisOf(result).confirmed
          ? IMPERATIVE.knownThreat
          : IMPERATIVE.dontOpen,
        showScore: true,
      };
    case "malicious":
      return { imperative: IMPERATIVE.dontOpen, showScore: true };
    case "suspicious":
      return { imperative: IMPERATIVE.noPayment, showScore: true };
    case "safe":
      if (result.impersonates) {
        // No check flagged it, but a green band, "High confidence", and a
        // low score would contradict the instruction. The word reads
        // "Look-alike" (`verdictWord`); the score moves to the details.
        return {
          imperative: IMPERATIVE.lookAlike,
          showScore: false,
          tone: "suspicious",
          confidenceNote: basisOf(result).clean
            ? CONFIDENCE_NOTE.lookAlike
            : CONFIDENCE_NOTE.lookAlikeMinor,
        };
      }
      if (result.addressUnchecked) {
        // The parser that spots look-alikes failed to load. "Looks safe to
        // open" and "High confidence" would vouch for an address nobody
        // checked; say what to do and why, and move the score to the
        // details.
        return {
          imperative: IMPERATIVE.unchecked,
          showScore: false,
          tone: "unknown",
          confidenceNote: CONFIDENCE_NOTE.unchecked,
        };
      }
      if (result.mismatch) {
        return {
          imperative: `${expectedSiteNote(result.mismatch)} ${IMPERATIVE.unchecked}`,
          showScore: false,
          tone: "suspicious",
          confidenceNote: CONFIDENCE_NOTE.mismatch,
        };
      }
      return {
        imperative: isProvisionalSafe(result)
          ? IMPERATIVE.provisionalSafe
          : IMPERATIVE.safe,
        showScore: true,
      };
    case "unknown":
      return { imperative: IMPERATIVE.unknown, showScore: false };
    default:
      return { imperative: IMPERATIVE.error, showScore: false };
  }
}

/**
 * The guidance for a verified shared snapshot, and only a verified one: the
 * shared band, the page's metadata and the share card all use it. One signed
 * without a basis keeps the hedged forms.
 */
export function getSharedGuidance(
  snapshot: Pick<SharedSnapshot, "verdict" | "basis">,
  impersonates: string | null,
): VerdictGuidance {
  return getVerdictGuidance({
    verdict: snapshot.verdict,
    threatInfo: null,
    basis: snapshot.basis ?? null,
    impersonates,
  });
}

/**
 * What can still land on a scan's band, as far as the link's address check
 * knows. Only a Safe result depends on it: it reads "Look-alike" when the
 * link spells out another site and "Unconfirmed" when the check failed.
 */
export interface BandOutcomes {
  /** The link spells out another site, or the check hasn't said yet. */
  lookAlike: boolean;
  /** The check failed, or hasn't said yet. */
  unconfirmed: boolean;
  mismatch?: string | null;
}

/**
 * Every word, instruction and note the band can still land on. BandRoom
 * reserves the longest of each before the verdict arrives.
 */
export function bandSays({ lookAlike, unconfirmed, mismatch }: BandOutcomes) {
  return {
    words: [
      "Safe",
      "Suspicious",
      "Malicious",
      "Critical",
      "Error",
      "Unknown",
      ...(mismatch ? [DIFFERENT_SITE] : []),
      ...(lookAlike ? [LOOK_ALIKE_WORD] : []),
      ...(unconfirmed ? [UNCONFIRMED_WORD] : []),
    ],
    imperatives: [
      IMPERATIVE.knownThreat,
      IMPERATIVE.dontOpen,
      IMPERATIVE.noPayment,
      IMPERATIVE.provisionalSafe,
      IMPERATIVE.safe,
      IMPERATIVE.error,
      IMPERATIVE.unknown,
      ...(mismatch
        ? [`${expectedSiteNote(mismatch)} ${IMPERATIVE.unchecked}`]
        : []),
      ...(lookAlike ? [IMPERATIVE.lookAlike] : []),
      ...(unconfirmed ? [IMPERATIVE.unchecked] : []),
    ],
    notes: [
      ...(mismatch ? [CONFIDENCE_NOTE.mismatch] : []),
      ...(lookAlike
        ? [CONFIDENCE_NOTE.lookAlike, CONFIDENCE_NOTE.lookAlikeMinor]
        : []),
      ...(unconfirmed ? [CONFIDENCE_NOTE.unchecked] : []),
    ],
  };
}

/** "Malicious band 55–79". */
export function getScoreBandText(score: number): string {
  const { label, min, max } = scoreBand(score);
  return `${label} band ${min}–${max}`;
}

const LIST_SCOPE = "Threat lists check the original link.";

/** Name a destination only if the browser stops where the probe stopped.
 * The report and its spoken announcement use the same account. */
export function destinationNotice(
  result: Pick<GuidanceInput, "url" | "signals">,
): [lead: string, host?: string, tail?: string] | null {
  const chain = result.signals?.redirectChain;
  const data = chain?.data;
  if (!result.url || chain?.status !== "success" || !data) return null;
  // The next request may have timed out after an observed redirect.
  // finalUrl can then name a site the scanner never reached.
  if (!data.reachable || data.terminalError) {
    return hasUnfollowedRedirect(data)
      ? ["We couldn't confirm the final destination."]
      : null;
  }
  const end = hostOf(data.finalUrl);
  const changed = end && end !== hostOf(result.url);
  if (hasUnfollowedRedirect(data)) {
    const refresh = pageForward(data);
    const next = refresh && hostOf(refresh);
    if (!next) return ["We couldn't confirm the final destination."];
    const reached = changed ? `Reached ${end}. ` : "";
    return [
      `${reached}The page forwards to `,
      next,
      `. We didn't check that destination.${changed ? ` ${LIST_SCOPE}` : ""}`,
    ];
  }
  const last = data.hops?.at(-1);
  if (!data.totalHops || !last || REDIRECT_STATUSES.has(last.status))
    return null;
  return changed ? ["Ends at ", end, `. ${LIST_SCOPE}`] : null;
}

/**
 * What the polite live region says when a result is shown, e.g.
 * "Result for evil.example: Malicious, 73 out of 100. Don't open this
 * link." Naming the host makes two opened results with the same verdict
 * read differently.
 */
export function getVerdictAnnouncement(result: GuidanceInput): string {
  const guidance = getVerdictGuidance(result);
  const score =
    guidance.showScore && result.threatInfo
      ? `, ${result.threatInfo.score} out of 100`
      : "";
  const host = result.url ? hostOf(result.url) : null;
  const subject = host ? `Result for ${host}` : "Result";
  // The live region has no anatomy line: it states the owner itself, or
  // that the address couldn't be checked.
  const owner =
    result.impersonates && result.registeredDomain
      ? ` ${ownershipSentence(result.registeredDomain, result.impersonates)}`
      : isUncheckedSafe(result)
        ? ` ${CONFIDENCE_NOTE.unchecked}`
        : "";
  const destination = destinationNotice(result);
  const route = destination ? ` ${destination.join("")}` : "";
  const comparison =
    result.mismatch && (result.verdict !== "safe" || result.impersonates)
      ? ` ${expectedSiteNote(result.mismatch)}`
      : "";
  return `${subject}: ${verdictWord(result)}${score}. ${guidance.imperative}${owner}${comparison}${route}`;
}

/**
 * "What to do" in the verdict details. A look-alike that no check flagged
 * gets the hedged steps instead of the engine's ("Still check who sent the
 * link before you sign in"), which would read as permission to sign in.
 */
export function getVerdictRecommendations(result: GuidanceInput): string[] {
  if (
    result.impersonates &&
    (result.verdict === "safe" || result.verdict === "unknown")
  ) {
    return [
      "Don't sign in, pay, or enter codes on this site.",
      `To reach ${result.impersonates}, type its address yourself or use its app.`,
    ];
  }
  if (result.mismatch && result.verdict === "safe")
    return [IMPERATIVE.lookAlike];
  return result.threatInfo?.recommendations ?? [];
}

/** Confidence measures reputation coverage only, so these say what it isn't. */
export function getConfidenceReasons(result: GuidanceInput): string[] {
  const reasons = result.threatInfo?.confidenceReasons ?? [];
  if (isLookAlikeSafe(result)) {
    return [
      ...reasons.slice(0, 3),
      `Confidence covers reputation only; the address still imitates ${result.impersonates}.`,
    ];
  }
  if (isUncheckedSafe(result)) {
    return [
      ...reasons.slice(0, 3),
      "Confidence covers reputation only; we couldn't check whether the address imitates another site.",
    ];
  }
  return reasons;
}

/**
 * Whether the band shows the one-line summary: not when the open checks
 * below state the same facts, nor for a clean, fully covered Safe result,
 * whose instruction already says it. It stays in the data for shares,
 * exports and history search.
 */
export function shouldShowVerdictSummary(
  result: Pick<AnalysisResult, "verdict" | "threatInfo" | "metadata">,
  evidenceShown = false,
): boolean {
  if (!result.threatInfo?.summary || evidenceShown) {
    return false;
  }
  if (result.verdict !== "safe") {
    return true;
  }

  return (
    result.threatInfo.hasPositiveEvidence ||
    result.threatInfo.limitations.length > 0 ||
    result.metadata.partialFailure
  );
}

/**
 * A Safe result's summary when the engine scored nothing and every check
 * finished in full (`buildSummary` in `lib/domain/verdict.ts`).
 */
export const NOTHING_FLAGGED_SUMMARY = "No check flagged this link.";

/**
 * Whether a verified shared band prints the snapshot's summary, the one
 * sentence a recipient gets on why. "No check flagged this link." only
 * repeats "Looks safe to open." and the note under a look-alike.
 */
export function shouldShowSharedSummary(
  snapshot: Pick<SharedSnapshot, "verdict" | "summary" | "basis">,
  impersonates: string | null,
): boolean {
  if (snapshot.summary !== NOTHING_FLAGGED_SUMMARY) {
    return Boolean(snapshot.summary);
  }
  const guidance = getSharedGuidance(snapshot, impersonates);
  return !guidance.confidenceNote && guidance.imperative !== IMPERATIVE.safe;
}

/**
 * One sentence naming the checks that limited coverage, from the same
 * `getLimitedChecks` list as the summary's "some checks were limited", so
 * the two always agree. Null when every check ran in full, or when the
 * verdict line already says the scan failed.
 */
export function getCoverageCaveat(
  result: Pick<AnalysisResult, "verdict" | "signals"> &
    Partial<Pick<AnalysisResult, "metadata">>,
  destinationShown = false,
): string | null {
  if (result.verdict === "error" || isLegacySignalRecord(result.signals)) {
    return null;
  }

  const checks = getLimitedChecks(
    result.signals,
    evidenceTimeOf(result.metadata ?? {}) ?? Date.now(),
  ).filter(
    // Unknown's summary (no answer from the site at all) or the
    // destination warning already explains these.
    (check) =>
      !(
        (check.kind === "unreachable" &&
          (result.verdict === "unknown" || destinationShown)) ||
        (check.kind === "certificate-unavailable" &&
          result.verdict === "unknown")
      ),
  );

  return describeLimitedChecks(checks);
}
