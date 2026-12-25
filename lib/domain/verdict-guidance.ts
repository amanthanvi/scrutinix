import { hostOf } from "@/lib/domain/url";
import {
  REDIRECT_STATUSES,
  hasUnfollowedRedirect,
  pageForward,
} from "@/lib/domain/signal-severity";
import { capitalize } from "@/lib/domain/copy";
import { describeLimitedChecks, getLimitedChecks } from "@/lib/domain/coverage";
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

type GuidanceInput = Pick<AnalysisResult, "verdict" | "threatInfo"> & {
  /** `checkedAt`/`completedAt` date the evidence (`getVerdictBasis`). */
  metadata?:
    | (Pick<AnalysisResult["metadata"], "partialFailure"> &
        Partial<Pick<AnalysisResult["metadata"], "checkedAt" | "completedAt">>)
    | null;
  /** Optional: shared snapshots and legacy records carry no signals. */
  signals?: AnalysisResult["signals"] | null;
  /** When present, the announcement names the host it is about. */
  url?: string | null;
  /**
   * A domain the link spells out but does not belong to
   * (`LinkAnatomy.impersonates`). Presentation only, never the score or
   * the stored verdict: a Safe verdict is shown as "Look-alike"
   * (`verdictWord`), with a hardened instruction, a plain note instead of
   * the reassuring confidence line, a caution band, and its score moved to
   * the details (`getUnderlyingVerdictNote`). Unknown keeps its own word
   * and instruction. The owner fact itself is said once, by
   * `ownershipSentence`, in the anatomy line.
   */
  impersonates?: string | null;
  /**
   * The look-alike check couldn't run: the link parser failed to load, so
   * whether the address imitates another site is unknown. Presentation
   * only, like `impersonates`: a Safe verdict is shown as "Unconfirmed"
   * (`verdictWord`) with a neutral band, no score, an instruction to check
   * the address, and a note saying why in place of the confidence line.
   * While the parser is still loading nothing is stated at all
   * (`ADDRESS_CHECK_PENDING`).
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
   * A verified shared snapshot's signed basis (`SharedSnapshot.basis`),
   * standing in for the threatInfo, metadata, and signals a snapshot
   * doesn't carry. Absent for a result: its basis is read from the result
   * itself (`getVerdictBasis`), so the two word the instruction the same.
   */
  basis?: VerdictBasis | null;
};

/** The facts the instruction is worded from (`getVerdictBasis`). */
function basisOf(
  result: Pick<GuidanceInput, "threatInfo" | "metadata" | "signals" | "basis">,
): VerdictBasis {
  return result.basis ?? getVerdictBasis(result);
}

const VERDICTS: readonly Verdict[] = [
  "safe",
  "suspicious",
  "malicious",
  "critical",
  "unknown",
  "error",
];

export interface VerdictGuidance {
  /** What the person should do, shown directly under the verdict word. */
  imperative: string;
  /** False when a number would imply a check that never happened. */
  showScore: boolean;
  /**
   * The band's colour. Normally the verdict; a look-alike Safe takes the
   * caution surface so the colour never reassures
   * while the instruction warns.
   */
  tone: Verdict;
  /**
   * Replaces the "<X> confidence" line when the verdict's confidence would
   * read as an endorsement of a look-alike. Null otherwise.
   */
  confidenceNote: string | null;
}

export function verdictLabel(verdict: Verdict | string): string {
  return capitalize(verdict);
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

/** The word a Safe look-alike is shown as, everywhere a verdict is named. */
export const LOOK_ALIKE_WORD = "Look-alike";

/**
 * A Safe verdict on a link whose address couldn't be checked for a
 * look-alike (`addressUnchecked`). An actual look-alike outranks it.
 */
export function isUncheckedSafe(
  result: Pick<GuidanceInput, "verdict" | "impersonates" | "addressUnchecked">,
): boolean {
  return (
    result.verdict === "safe" &&
    !result.impersonates &&
    Boolean(result.addressUnchecked)
  );
}

/**
 * The word a Safe verdict is shown as when its address couldn't be checked:
 * the checks found nothing, but we can't say the link is what it claims.
 */
export const UNCONFIRMED_WORD = "Unconfirmed";

/**
 * What the band says in place of a Safe verdict while the address check
 * is still loading. Nothing reassuring (or alarming) is stated until it
 * settles; rows hold "—" the same way.
 */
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
  return verdictLabel(result.verdict);
}

/**
 * What a share preview leads with: the verdict word (`verdictWord`); a
 * Safe look-alike's page title names the imitated site, since many chat
 * clients show only the title and image. `short` is the card's one word,
 * whose ownership line names both domains.
 */
export function shareHeadline(
  result: Pick<GuidanceInput, "verdict" | "impersonates">,
  { short = false }: { short?: boolean } = {},
): string {
  if (isLookAlikeSafe(result) && !short) {
    return `${LOOK_ALIKE_WORD} of ${result.impersonates}`;
  }
  return verdictWord(result);
}

/**
 * Whether we may say no check flagged the link: only when the verdict
 * engine scored nothing against it. A Safe verdict can still carry minor
 * findings (one VirusTotal engine, a few structure points), and a shared
 * snapshot without a basis carries no evidence to say either way.
 */
function nothingFlagged(
  result: Pick<GuidanceInput, "threatInfo" | "basis">,
): boolean {
  return basisOf(result).clean;
}

/**
 * Where a Safe look-alike's own verdict and score live, since its band
 * shows "Look-alike" and no score: "No check flagged it: on their own, the
 * checks scored it Safe, 4 out of 100." It only says nothing was flagged
 * when that is true. An "Unconfirmed" Safe states them the same way. Null
 * for every other result.
 */
export function getUnderlyingVerdictNote(
  result: Pick<
    GuidanceInput,
    | "verdict"
    | "impersonates"
    | "addressUnchecked"
    | "threatInfo"
    | "basis"
    | "mismatch"
  >,
): string | null {
  if (
    !isLookAlikeSafe(result) &&
    !isUncheckedSafe(result) &&
    !(result.verdict === "safe" && result.mismatch)
  ) {
    return null;
  }
  const score = result.threatInfo
    ? `, ${clampScore(result.threatInfo.score)} out of 100`
    : "";
  const scored = `the checks scored it ${verdictLabel(result.verdict)}${score}.`;
  return nothingFlagged(result)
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

/**
 * A Safe verdict we cannot fully stand behind: confidence below high, a
 * check that failed or only partly finished, or one with minor warning
 * signs (or a shared snapshot with no basis to say otherwise).
 */
export function isProvisionalSafe(result: GuidanceInput): boolean {
  if (result.verdict !== "safe") {
    return false;
  }

  const basis = basisOf(result);
  return basis.confidence !== "high" || !basis.clean || basis.partial;
}

export function getVerdictGuidance(result: GuidanceInput): VerdictGuidance {
  const verdict = result.verdict;
  const base = {
    tone: VERDICTS.includes(verdict) ? verdict : ("error" as const),
    confidenceNote: null,
  };
  return { ...base, ...getInstruction(result) };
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
  /** Why an "Unconfirmed" Safe carries no score or confidence on its band. */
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
          confidenceNote: nothingFlagged(result)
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
 * The guidance for a verified shared snapshot: its verdict and the basis
 * the server signed with it, plus the look-alike from Scrutinix's own
 * anatomy of the link. The shared band, the page's metadata, and the share
 * card all take their instruction from here, so a recipient reads what the
 * sender's band said. A snapshot signed before the basis existed keeps the
 * hedged forms ("Probably safe — still check who sent it.", a plain
 * "Don't open this link."). Call it only with a verified snapshot.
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

/** Before the link's address check has said anything: any band. */
export const ANY_BAND: BandOutcomes = { lookAlike: true, unconfirmed: true };

/**
 * Possible words, instructions and notes for the current address check.
 * Keep the ordinary scored outcomes and retry action (`beside`) separate
 * from Unknown and address overrides (`across`). BandRoom reserves the
 * longest applicable instruction before the verdict arrives.
 */
export function bandSays(outcomes: BandOutcomes = ANY_BAND) {
  const { lookAlike, unconfirmed } = outcomes;
  return {
    beside: {
      words: (
        ["safe", "suspicious", "malicious", "critical", "error"] as const
      ).map(verdictLabel),
      imperatives: [
        IMPERATIVE.knownThreat,
        IMPERATIVE.dontOpen,
        IMPERATIVE.noPayment,
        IMPERATIVE.provisionalSafe,
        IMPERATIVE.safe,
        IMPERATIVE.error,
      ],
    },
    across: {
      words: [
        verdictLabel("unknown"),
        ...(outcomes.mismatch ? [DIFFERENT_SITE] : []),
        ...(lookAlike ? [LOOK_ALIKE_WORD] : []),
        ...(unconfirmed ? [UNCONFIRMED_WORD] : []),
      ],
      imperatives: [
        IMPERATIVE.unknown,
        ...(outcomes.mismatch
          ? [`${expectedSiteNote(outcomes.mismatch)} ${IMPERATIVE.unchecked}`]
          : []),
        ...(lookAlike ? [IMPERATIVE.lookAlike] : []),
        ...(unconfirmed ? [IMPERATIVE.unchecked] : []),
      ],
      notes: [
        ...(outcomes.mismatch ? [CONFIDENCE_NOTE.mismatch] : []),
        ...(lookAlike
          ? [CONFIDENCE_NOTE.lookAlike, CONFIDENCE_NOTE.lookAlikeMinor]
          : []),
        ...(unconfirmed ? [CONFIDENCE_NOTE.unchecked] : []),
      ],
    },
  };
}

/** Clamp a stored score into the 0-100 range the meter promises. */
export function clampScore(score: number | null | undefined): number {
  return Math.min(Math.max(Math.round(score ?? 0), 0), 100);
}

/** The band a score falls in, worded for display: "Malicious band 55–79". */
export function getScoreBandText(score: number): string {
  if (score >= 80) return "Critical band 80–100";
  if (score >= 55) return "Malicious band 55–79";
  if (score >= 25) return "Suspicious band 25–54";
  return "Safe band 0–24";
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
  const score = guidance.showScore
    ? `, ${clampScore(result.threatInfo?.score)} out of 100`
    : "";
  const host = result.url ? announcementHost(result.url) : null;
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

/**
 * "Why <X> confidence" in the details. Confidence measures reputation
 * coverage only, so a look-alike Safe says that its address still imitates
 * another site, and an "Unconfirmed" Safe that its address wasn't checked.
 */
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

function announcementHost(url: string): string | null {
  try {
    return new URL(url).hostname || null;
  } catch {
    return null;
  }
}

/**
 * Whether the verdict band should show the one-line summary as its
 * "because" line. It only appears when it adds information:
 *
 * - Not when the evidence below states it (`evidenceShown`): the Summary
 *   questions answer "Has it been reported?" and "What else raises
 *   concern?" with the same facts, and the Full rows state each check, so
 *   the line would say one fact twice. It can appear while checks are
 *   collapsed or when a legacy record has no individual findings.
 * - Not for a clean, fully covered Safe result: "Looks safe to open."
 *   already says it.
 *
 * The summary stays in the data for shares, exports, and history search.
 */
export function shouldShowVerdictSummary(
  result: Pick<AnalysisResult, "verdict" | "threatInfo"> & {
    metadata?: Pick<AnalysisResult["metadata"], "partialFailure"> | null;
  },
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
    Boolean(result.metadata?.partialFailure)
  );
}

/**
 * A Safe result's summary when the engine scored nothing and every check
 * finished in full (`buildSummary` in `lib/domain/verdict.ts`).
 */
export const NOTHING_FLAGGED_SUMMARY = "No check flagged this link.";

/**
 * Whether a verified shared band prints the snapshot's summary. With no
 * evidence beneath it, it is the one sentence a recipient gets on why, so
 * it shows, except where it only repeats the instruction: under "Looks
 * safe to open.", "No check flagged this link." says it again, and the
 * sender's band left it out too (`shouldShowVerdictSummary`). "…, but some
 * checks were limited." adds something, so it stays.
 */
export function shouldShowSharedSummary(
  snapshot: Pick<SharedSnapshot, "verdict" | "summary" | "basis">,
  impersonates: string | null,
): boolean {
  if (!snapshot.summary) return false;
  const saysLooksSafe =
    snapshot.verdict === "safe" &&
    !impersonates &&
    !isProvisionalSafe({
      verdict: snapshot.verdict,
      threatInfo: null,
      basis: snapshot.basis ?? null,
    });
  return !(saysLooksSafe && snapshot.summary === NOTHING_FLAGGED_SUMMARY);
}

/**
 * One sentence naming the checks that limited coverage, e.g. "VirusTotal
 * didn't finish; TLS Certificate couldn't be fully verified." Built from
 * the same `getLimitedChecks` list the verdict summary's "some checks were
 * limited" comes from, so the two always agree. Null when every check ran
 * in full - or when the verdict line already says the scan failed. Legacy
 * records get no caveat either: their checks finished but were never
 * stored (the sanitizer fills each as a "missing" error), and the legacy
 * notice beside the result says exactly that. A stale
 * VirusTotal analysis is aged at the result's check time (`evidenceTimeOf`),
 * the clock its verdict, basis, and Summary use, so a reopened result says
 * what its verdict was built on.
 */
export function getCoverageCaveat(
  result: Pick<AnalysisResult, "verdict" | "signals"> & {
    metadata?: Partial<
      Pick<AnalysisResult["metadata"], "checkedAt" | "completedAt">
    > | null;
  },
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
