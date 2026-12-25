import {
  describeCertificateProblem,
  otherSiteCertificateNote,
  STAYS_ON_HTTP_CERTIFICATE_NOTE,
} from "@/lib/domain/certificate";
import {
  capitalize,
  countOf,
  daysSince,
  formatAge,
  formatList,
} from "@/lib/domain/copy";
import { getLimitedChecks } from "@/lib/domain/coverage";
import {
  describeFeedMatch,
  describeSafeBrowsingThreats,
  feedDisplayNames,
  isElsewhereOnHost,
} from "@/lib/domain/feed-copy";
import { patternFlaggedBy } from "@/lib/domain/pattern-copy";
import { getRegistrableDomain } from "@/lib/domain/registrable-domain";
import { redirectsOverHttp } from "@/lib/domain/redirects";
import {
  feedMatchWeight,
  staleVtAnalysisDays,
  VT_CONVICTION_ENGINES,
} from "@/lib/domain/reputation";
import {
  FRESH_CERTIFICATE_DAYS,
  getSignalSeverity,
  hasUnfollowedRedirect,
  LONG_REDIRECT_CHAIN_HOPS,
  MANY_FRAMES,
  NEW_DOMAIN_DAYS,
  OBFUSCATION_HINTS,
  YOUNG_DOMAIN_DAYS,
} from "@/lib/domain/signal-severity";
import type {
  AnalysisResult,
  SignalName,
  SignalResults,
  ThreatInfo,
  Verdict,
} from "@/lib/domain/types";
import { signalLabels, signalNames } from "@/lib/domain/types";
import { scoreBand } from "@/lib/domain/score-bands";
import { hostOf } from "@/lib/domain/url";
import { evidenceTimeOf } from "@/lib/domain/verdict-basis";
import { NOTHING_FLAGGED_SUMMARY } from "@/lib/domain/verdict-guidance";

interface Subject {
  /** More than one name joins the sentence's own list. */
  text: string | readonly string[];
  kind: "source" | "sign";
  group: string;
}

interface Contribution {
  /** The check this evidence came from. */
  signal: SignalName;
  score: number;
  category: string;
  reason: string;
  quality: "high" | "medium" | "low";
  /**
   * How the one-line summary names this evidence. "source" subjects are
   * reputation sources that flagged the link ("7 VirusTotal engines");
   * "sign" subjects are warning signs found in the link itself ("a newly
   * registered domain"), always a singular phrase, so one sign "makes" and
   * several "make". Contributions sharing a group collapse to the
   * highest-scoring subject. Negative (exculpatory) evidence has none.
   */
  subject?: Subject;
}

/** What a scorer returns; `collectContributions` tags it with its signal. */
type ScoredItem = Omit<Contribution, "signal">;

/**
 * One scorer per signal, so every contribution knows its source check.
 * `asOf` is when the evidence was gathered; only ages read it.
 */
const SCORERS: ReadonlyArray<
  readonly [SignalName, (signals: SignalResults, asOf: number) => ScoredItem[]]
> = [
  ["virusTotal", scoreVirusTotal],
  ["googleSafeBrowsing", scoreGoogleSafeBrowsing],
  ["threatFeeds", scoreThreatFeeds],
  ["mlEnsemble", scoreMlEnsemble],
  ["ssl", scoreSsl],
  ["dns", scoreDns],
  ["redirectChain", scoreRedirects],
  ["whois", scoreWhois],
];

/**
 * Every finding the engine scores, before discounts. Tests read it to hold
 * /about's rows and the Summary's questions to what was scored.
 */
export function collectContributions(
  signals: SignalResults,
  asOf: number = Date.now(),
): Contribution[] {
  return SCORERS.flatMap(([signal, score]) =>
    score(signals, asOf).map((item) => ({ ...item, signal })),
  );
}

/** The checks that added score; negative evidence isn't a driver. */
export function getScoredSignals(
  signals: SignalResults,
  asOf: number = Date.now(),
): ReadonlySet<SignalName> {
  return new Set(
    collectContributions(signals, asOf)
      .filter((item) => item.score > 0)
      .map((item) => item.signal),
  );
}

/**
 * Fills `threatInfo.scoredSignals` on a result saved before the field
 * existed, judged at the entry's check time (`evidenceTimeOf`) as its
 * verdict was. The stored verdict, score and copy stay as saved, and so
 * does an explicit list, even an empty one.
 */
export function withScoredSignals<
  T extends Pick<AnalysisResult, "signals" | "threatInfo"> & {
    metadata?: Partial<
      Pick<AnalysisResult["metadata"], "checkedAt" | "completedAt">
    > | null;
  },
>(result: T): T {
  if (!result.threatInfo || result.threatInfo.scoredSignals !== undefined) {
    return result;
  }

  const scored = getScoredSignals(
    result.signals,
    evidenceTimeOf(result.metadata ?? {}) ?? Date.now(),
  );
  return {
    ...result,
    threatInfo: {
      ...result.threatInfo,
      scoredSignals: signalNames.filter((name) => scored.has(name)),
    },
  };
}

/**
 * The verdict and its threat info. `asOf` is when the evidence was gathered
 * (`evidenceTimeOf`): a cache hit passes the original scan's check time.
 */
export function buildThreatAssessment(
  signals: SignalResults,
  asOf: number = Date.now(),
): Pick<AnalysisResult, "verdict" | "threatInfo"> {
  if (!signalNames.some((name) => signals[name].status === "success")) {
    return {
      verdict: "error",
      threatInfo: null,
    };
  }

  const contributions = collectContributions(signals, asOf);

  applyExculpatoryEvidence(signals, contributions, asOf);

  const score = clamp(
    contributions.reduce((total, item) => total + item.score, 0),
    0,
    100,
  );
  const bandedVerdict = scoreBand(score).verdict;
  // A dead host must not read as "Safe": the site itself could not be
  // inspected, so it was not cleared. Positive-scored verdicts are never downgraded - threat
  // feeds can rightfully convict a currently-unreachable domain.
  const verdict: Verdict =
    bandedVerdict === "safe" && isUnreachable(signals)
      ? "unknown"
      : bandedVerdict;
  const reasons = [...new Set(contributions.map((item) => item.reason))];
  const categories = [...new Set(contributions.map((item) => item.category))];
  const limitations = buildLimitations(signals, asOf);
  // The "some checks were limited" claim and the coverage caveat come from
  // this one list; `limitations` keeps the detailed strings for Details and
  // the confidence math.
  const limitedCoverage = getLimitedChecks(signals, asOf).length > 0;
  const confidence = calculateConfidence({
    signals,
    verdict,
    contributions,
    limitations,
    asOf,
  });

  const confidenceLabel = scoreToConfidenceLabel(confidence);
  const hasPositiveEvidence = contributions.some((item) => item.score > 0);
  const chain = signals.redirectChain.data;
  const threatInfo: ThreatInfo = {
    verdict,
    confidence: Number(confidence.toFixed(2)),
    confidenceLabel,
    hasPositiveEvidence,
    scoredSignals: signalNames.filter((name) =>
      contributions.some((item) => item.signal === name && item.score > 0),
    ),
    confidenceReasons: buildConfidenceReasons(signals, verdict, limitations),
    score,
    summary: buildSummary(verdict, contributions, limitedCoverage),
    categories,
    reasons: reasons.length ? reasons : [NOTHING_FLAGGED_SUMMARY],
    recommendations: buildRecommendations(verdict, {
      limitedCoverage,
      // Same rule as the "Probably safe" imperative (`isProvisionalSafe`),
      // so the first "What to do" item never repeats it. A check that
      // failed or only partly finished is `limitedCoverage`.
      provisional:
        confidenceLabel !== "high" ||
        hasPositiveEvidence ||
        Boolean(chain && hasUnfollowedRedirect(chain)),
      threat: listedThreatKind(signals),
    }),
    limitations,
  };

  return {
    verdict,
    threatInfo,
  };
}

/**
 * True when no live probe got anything out of the host: the redirect probe
 * failed or received no HTTP status AND no TLS service answered. (A host
 * that doesn't resolve at all fails both probes by construction.)
 */
function isUnreachable(signals: SignalResults): boolean {
  const { redirectChain: redirect, ssl } = signals;
  const redirectUninspectable =
    redirect.status === "error" ||
    (redirect.data?.reachable === false &&
      redirect.data.terminalStatus === null);
  const sslUnavailable =
    ssl.status === "error" || ssl.data?.available === false;

  return redirectUninspectable && sslUnavailable;
}

/**
 * Negative evidence: overwhelming clean reputation and long domain history
 * subtract from the score - but never haggle down a confirmed hit (any
 * single contribution >= 45 disables the discounts).
 */
function applyExculpatoryEvidence(
  signals: SignalResults,
  contributions: Contribution[],
  asOf: number,
) {
  if (contributions.some((item) => item.score >= 45)) {
    return;
  }

  const vt = signals.virusTotal;
  if (
    vt.status === "success" &&
    vt.data &&
    staleVtAnalysisDays(signals, asOf) === null &&
    vt.data.harmless >= 60 &&
    vt.data.malicious === 0 &&
    vt.data.suspicious === 0
  ) {
    contributions.push({
      signal: "virusTotal",
      score: -10,
      category: "Reputation",
      reason: `${vt.data.harmless} VirusTotal engines independently rate this URL harmless.`,
      quality: "high",
    });
  }

  const hasReputationHit = contributions.some(
    (item) => item.score > 0 && REPUTATION_SIGNALS.has(item.signal),
  );
  const whois = signals.whois;
  if (
    !hasReputationHit &&
    whois.status === "success" &&
    whois.data &&
    whois.data.ageDays !== null &&
    whois.data.ageDays >= 365 * 5 &&
    !whois.data.subdomainOf &&
    !whois.data.sharedPlatform
  ) {
    contributions.push({
      signal: "whois",
      score: -8,
      category: "Domain Age",
      reason: `The domain has ${Math.floor(whois.data.ageDays / 365)} years of registration history, which weighs against impersonation.`,
      quality: "medium",
    });
  }
}

/** Sub-conviction ladder: one detection and two detections must differ. */
const VT_MALICIOUS_LADDER = [12, 22, 32, 42] as const;

function scoreVirusTotal(signals: SignalResults): ScoredItem[] {
  const signal = signals.virusTotal;
  if (signal.status !== "success" || !signal.data) {
    return [];
  }

  const { malicious, suspicious } = signal.data;
  const contributions: ScoredItem[] = [];

  if (malicious > 0) {
    // This many corroborating engines convict on their own (55+).
    const score =
      malicious >= VT_CONVICTION_ENGINES
        ? Math.min(55 + (malicious - VT_CONVICTION_ENGINES) * 5, 85)
        : (VT_MALICIOUS_LADDER[malicious - 1] ?? 12);
    contributions.push({
      score,
      category: "Reputation",
      reason: `${countOf(malicious, "VirusTotal engine")} marked this link as malicious.`,
      quality: "high",
      subject: {
        text: countOf(malicious, "VirusTotal engine"),
        kind: "source",
        group: "virusTotal",
      },
    });
  }

  if (suspicious > 0) {
    contributions.push({
      score: Math.min(suspicious * 4, 16),
      category: "Reputation",
      reason: `${countOf(suspicious, "VirusTotal engine")} marked this link as suspicious.`,
      quality: "high",
      subject: {
        text: countOf(suspicious, "VirusTotal engine"),
        kind: "source",
        group: "virusTotal",
      },
    });
  }

  return contributions;
}

function scoreGoogleSafeBrowsing(signals: SignalResults): ScoredItem[] {
  const matches = signals.googleSafeBrowsing.data?.matches ?? [];
  if (matches.length === 0) {
    return [];
  }

  const threatTypes = new Set(matches.map((match) => match.threatType));
  // A confirmed Google match convicts by itself (62 > malicious threshold);
  // additional distinct threat types stack toward critical.
  return [
    {
      score: Math.min(62 + (threatTypes.size - 1) * 6, 74),
      category: "Google Safe Browsing",
      reason: `Google Safe Browsing lists this link for ${describeSafeBrowsingThreats(matches)}.`,
      quality: "high",
      subject: {
        text: "Google Safe Browsing",
        kind: "source",
        group: "googleSafeBrowsing",
      },
    },
  ];
}

function scoreThreatFeeds(signals: SignalResults): ScoredItem[] {
  return (signals.threatFeeds.data?.matches ?? []).map((match) => {
    const { score, quality } = feedMatchWeight(match);
    return {
      score,
      category: "Threat Feed",
      reason: describeFeedMatch(match),
      quality,
      // A listing of a different link on this host is a warning sign, not
      // the feed vouching that this link is bad.
      subject: isElsewhereOnHost(match)
        ? {
            text: `another link on this site listed by ${feedDisplayNames[match.feed]}`,
            kind: "sign",
            group: "feed-host",
          }
        : {
            text: feedDisplayNames[match.feed],
            kind: "source",
            group: `feed:${match.feed}`,
          },
    };
  });
}

function scoreMlEnsemble(signals: SignalResults): ScoredItem[] {
  const signal = signals.mlEnsemble;
  if (signal.status !== "success" || !signal.data) {
    return [];
  }

  const contributions: ScoredItem[] = [];
  const consensusReason = (signal.data.reasons ?? []).find(Boolean);
  // Whichever member flagged it; the check's own name when neither did and
  // only their combined reading does.
  const members = patternFlaggedBy(signal.data);
  const flaggedBy = members.length > 0 ? members : ["the link pattern model"];
  const subject: Subject = { text: flaggedBy, kind: "source", group: "ml" };

  if (signal.data.consensusLabel === "malicious") {
    contributions.push({
      score: clamp(Math.round(signal.data.consensusScore * 45), 25, 45),
      category: "Behavioral Model",
      reason:
        consensusReason ??
        `${capitalize(formatList(flaggedBy))} flagged this link as malicious.`,
      quality: "medium",
      subject,
    });
  } else if (signal.data.consensusLabel === "risky") {
    contributions.push({
      score: Math.round(signal.data.consensusScore * 16),
      category: "Behavioral Model",
      reason:
        consensusReason ??
        `${capitalize(formatList(flaggedBy))} found this link risky.`,
      quality: "medium",
      subject,
    });
  }

  return contributions;
}

function scoreSsl(signals: SignalResults, asOf: number): ScoredItem[] {
  const signal = signals.ssl;
  if (signal.status !== "success" || !signal.data) {
    return [];
  }

  const contributions: ScoredItem[] = [];

  // Worded from the stored facts, never the raw verification code, so a
  // cached or older result reads the same plain sentence.
  const problem = describeCertificateProblem(signal.data, asOf);

  if (problem) {
    const state = signal.data.validationState;
    contributions.push({
      score: state === "invalid" ? 28 : 26,
      category: "TLS",
      reason: problem,
      quality: "low",
      subject: { text: `an ${state} certificate`, kind: "sign", group: "tls" },
    });
  }

  // Fresh certificate on a brand-new domain: a classic phishing setup
  // pattern. The certificate age alone is deliberately NOT scored -
  // short-lived certificates (Let's Encrypt renewals) make young certs
  // routine on legitimate sites.
  // Only the link's own certificate pairs with the link's domain age: one
  // read on the site an http:// link moves to (`otherSite`) is not its.
  const validFrom = signal.data.otherSite ? null : signal.data.validFrom;
  const whois = signals.whois;
  const domainAgeDays =
    whois.status === "success" && whois.data ? whois.data.ageDays : null;
  if (validFrom && domainAgeDays !== null && domainAgeDays < NEW_DOMAIN_DAYS) {
    const certAgeDays = daysSince(validFrom, asOf);
    if (certAgeDays !== null && certAgeDays < FRESH_CERTIFICATE_DAYS) {
      contributions.push({
        score: 12,
        category: "TLS",
        reason: `A certificate issued ${formatAge(certAgeDays)} ago on a domain registered ${formatAge(domainAgeDays)} ago matches a common phishing setup.`,
        quality: "medium",
        subject: {
          text: "a brand-new certificate on a brand-new domain",
          kind: "sign",
          group: "tls-fresh",
        },
      });
    }
  }

  return contributions;
}

function scoreDns(signals: SignalResults): ScoredItem[] {
  return (signals.dns.data?.anomalies ?? []).map((anomaly) => ({
    score: anomaly.includes("punycode") ? 8 : 4,
    category: "DNS",
    reason: anomaly,
    quality: "low" as const,
    subject: anomaly.includes("punycode")
      ? {
          // How the name is written, not what it imitates: "look-alike" is
          // the link anatomy's finding.
          text: "a name written in punycode",
          kind: "sign" as const,
          group: "dns-punycode",
        }
      : {
          text: "an unusual set of DNS records",
          kind: "sign" as const,
          group: "dns",
        },
  }));
}

function scoreRedirects(signals: SignalResults): ScoredItem[] {
  const signal = signals.redirectChain;
  if (signal.status !== "success" || !signal.data) {
    return [];
  }

  const data = signal.data;
  const contributions: ScoredItem[] = [];

  if (data.totalHops >= LONG_REDIRECT_CHAIN_HOPS) {
    contributions.push({
      score: 8,
      category: "Redirects",
      reason: `The URL redirected through ${countOf(data.totalHops, "hop")} before settling.`,
      quality: "low",
      subject: {
        text: "a long redirect chain",
        kind: "sign",
        group: "redirect-hops",
      },
    });
  }

  const downgradedToHttp = (data.hops ?? []).some(redirectsOverHttp);
  if (downgradedToHttp) {
    contributions.push({
      score: 10,
      category: "Redirects",
      reason: "The redirect chain downgrades or stays on HTTP.",
      quality: "medium",
      subject: {
        text: "a redirect over unencrypted HTTP",
        kind: "sign",
        group: "redirect-http",
      },
    });
  }

  // The classic shortener/lure pattern: any redirect that lands on a
  // different registrable domain than it started on.
  if (data.reachable && data.totalHops >= 1) {
    const fromDomain = registrableDomainOf(data.hops?.[0]?.url);
    const toDomain = registrableDomainOf(data.finalUrl);
    if (fromDomain && toDomain && fromDomain !== toDomain) {
      contributions.push({
        score: 14,
        category: "Redirects",
        reason: `The redirect chain crosses domains, from ${fromDomain} to ${toDomain}.`,
        quality: "medium",
        subject: {
          text: "a redirect to a different site",
          kind: "sign",
          group: "redirect-cross",
        },
      });
    }
  }

  const content = data.content;
  if (content) {
    const crossOriginPasswordHost = content.crossOriginPasswordFormHosts?.[0];
    if (content.passwordInputCount > 0 && crossOriginPasswordHost) {
      contributions.push({
        score: 20,
        category: "Page Content",
        reason: `The final page asks for credentials but submits its form to a different domain (${crossOriginPasswordHost}).`,
        quality: "medium",
        subject: {
          text: "a password form that sends to another site",
          kind: "sign",
          group: "page-password",
        },
      });
    }

    if (content.obfuscationHints.length >= OBFUSCATION_HINTS) {
      contributions.push({
        score: 10,
        category: "Page Content",
        reason: `The final page contains obfuscated script (${content.obfuscationHints.slice(0, 2).join(", ")}).`,
        quality: "low",
        subject: {
          text: "deliberately hidden page code",
          kind: "sign",
          group: "page-obfuscation",
        },
      });
    }

    if (content.hiddenIframeCount >= 1 || content.iframeCount >= MANY_FRAMES) {
      contributions.push({
        score: 8,
        category: "Page Content",
        reason:
          content.hiddenIframeCount >= 1
            ? `The final page embeds ${countOf(content.hiddenIframeCount, "hidden iframe")}.`
            : `The final page embeds ${countOf(content.iframeCount, "iframe")}.`,
        quality: "low",
        subject: {
          text:
            content.hiddenIframeCount >= 1
              ? `a page with ${countOf(content.hiddenIframeCount, "hidden frame")}`
              : `a page with ${countOf(content.iframeCount, "embedded frame")}`,
          kind: "sign",
          group: "page-iframes",
        },
      });
    }

    if (content.metaRefreshTarget) {
      const pageDomain = registrableDomainOf(data.finalUrl);
      const refreshDomain = registrableDomainOf(content.metaRefreshTarget);
      if (pageDomain && refreshDomain && pageDomain !== refreshDomain) {
        contributions.push({
          score: 8,
          category: "Page Content",
          reason: `The final page meta-refreshes to another domain (${refreshDomain}).`,
          quality: "low",
          subject: {
            text: "an automatic jump to another site",
            kind: "sign",
            group: "page-refresh",
          },
        });
      }
    }
  }

  return contributions;
}

function registrableDomainOf(url: string | undefined): string | null {
  const host = url ? hostOf(url) : null;
  return host ? getRegistrableDomain(host) : null;
}

function scoreWhois(signals: SignalResults): ScoredItem[] {
  const signal = signals.whois;
  if (signal.status !== "success" || !signal.data) {
    return [];
  }

  const contributions: ScoredItem[] = [];

  if (signal.data.ageDays !== null && signal.data.ageDays < NEW_DOMAIN_DAYS) {
    contributions.push({
      score: 15,
      category: "Domain Age",
      reason: `The domain is only ${formatAge(signal.data.ageDays)} old.`,
      quality: "medium",
      subject: {
        text: "a domain less than a month old",
        kind: "sign",
        group: "domain-age",
      },
    });
  } else if (
    signal.data.ageDays !== null &&
    signal.data.ageDays < YOUNG_DOMAIN_DAYS
  ) {
    contributions.push({
      score: 8,
      category: "Domain Age",
      reason: `The domain is fairly new: registered ${formatAge(signal.data.ageDays)} ago.`,
      quality: "low",
      subject: {
        text: "a recently registered domain",
        kind: "sign",
        group: "domain-age",
      },
    });
  }

  return contributions;
}

function buildLimitations(signals: SignalResults, asOf: number) {
  const { ssl, whois, redirectChain } = signals;
  const limitations = signalNames.flatMap((name) => {
    const signal = signals[name];
    const notes: string[] = [];

    if (signal.status === "error" || signal.status === "skipped") {
      if (signal.error) notes.push(signal.error);
    } else if (signal.data && "warnings" in signal.data) {
      notes.push(...(signal.data.warnings ?? []));
    }

    if (name === "ssl" && ssl.data?.validationState === "warning") {
      // Whose certificate it is, or that the link never asks for it, isn't
      // something the check missed.
      const site = ssl.data.otherSite;
      const whose = site ? otherSiteCertificateNote(site) : null;
      notes.push(
        ...ssl.data.observations.filter(
          (item) => item !== whose && item !== STAYS_ON_HTTP_CERTIFICATE_NOTE,
        ),
      );
    }
    // No certificate read (a plain-HTTP link with none in its path aside).
    if (
      name === "ssl" &&
      ssl.data &&
      !ssl.data.available &&
      !ssl.data.noHttps
    ) {
      notes.push(...ssl.data.observations);
    }
    if (name === "whois" && whois.data?.available === false) {
      notes.push(...whois.data.observations);
    }
    if (name === "redirectChain" && redirectChain.data?.reachable === false) {
      notes.push(...redirectChain.data.observations);
    }

    return notes.map((note) => `${signalLabels[name]}: ${note}`);
  });

  const staleDays = staleVtAnalysisDays(signals, asOf);
  if (staleDays !== null) {
    limitations.push(
      `${signalLabels.virusTotal}: The verdict draws on a VirusTotal analysis from ${countOf(staleDays, "day")} ago.`,
    );
  }

  return [...new Set(limitations)];
}

/**
 * Every number in the confidence figure. /about prints these directly
 * (`lib/domain/methodology.ts`), so the page states the engine's own
 * arithmetic. Adjustments are magnitudes; `calculateConfidence` applies
 * their signs.
 */
export const CONFIDENCE_POLICY = {
  start: 0.18,
  /** Per check that returned something to go on (`countDataRichSignals`). */
  perDataRichCheck: 0.06,
  /** Per check that finished with little to go on. */
  perThinCheck: 0.02,
  /** Per check that didn't apply (skipped). */
  perSkippedCheck: 0.01,
  /** Subtracted per check that failed. */
  perFailedCheck: 0.08,
  /** Subtracted per limitation noted with the result, up to the maximum. */
  perLimitation: 0.02,
  maxLimitations: 0.12,
  safe: {
    /** Per major list (VirusTotal, Google Safe Browsing, threat feeds) that answered clean. */
    perCleanList: 0.14,
    /** Subtracted per major list that didn't answer, or answered only in part. */
    perMissingList: 0.1,
    /** Subtracted when no major list answered clean. */
    noCleanList: 0.15,
  },
  risky: {
    perFlaggingList: 0.16,
    /** Subtracted per major list that answered clean, up to the maximum. */
    perCleanList: 0.04,
    maxCleanLists: 0.12,
    /** Subtracted per major list that didn't answer, or answered only in part. */
    perMissingList: 0.05,
    /** This many kinds of medium- or high-quality finding, or more. */
    corroboratedKinds: 2,
    corroborated: 0.08,
  },
  /** Times the model agreement share below. */
  modelAgreement: 0.08,
  modelAgreementShare: { agree: 1, oneMember: 0.55, disagree: 0.45 },
  caps: {
    /** Missing lists at which Safe takes the lower cap. */
    manyListsMissing: 2,
    safeOneListMissing: 0.79,
    safeListsMissing: 0.69,
    /** Safe on a VirusTotal analysis older than `VT_STALE_ANALYSIS_DAYS`. */
    safeStaleVirusTotal: 0.85,
    unknown: 0.4,
  },
  floor: 0.15,
  safeCeiling: 0.97,
  riskyCeiling: 0.99,
  /** The words: High from `high`, Moderate from `moderate`, else Low. */
  labels: { high: 0.85, moderate: 0.5 },
} as const;

function calculateConfidence({
  signals,
  verdict,
  contributions,
  limitations,
  asOf,
}: {
  signals: SignalResults;
  verdict: Verdict;
  contributions: Contribution[];
  limitations: string[];
  asOf: number;
}) {
  const count = (status: "success" | "skipped" | "error") =>
    signalNames.filter((name) => signals[name].status === status).length;
  const dataRichSignals = countDataRichSignals(signals);
  // A plain-HTTP link that never reaches HTTPS has no certificate: the
  // check ran, but it counts as one that didn't apply, as its cell says.
  const noCertificate = signals.ssl.data?.noHttps ? 1 : 0;
  const thinSignals = count("success") - noCertificate - dataRichSignals;
  const lists = readMajorLists(signals);
  const modelAgreement = getModelAgreement(signals);
  const corroboratedRiskCategories = new Set(
    contributions
      .filter((item) => item.score > 0 && item.quality !== "low")
      .map((item) => item.category),
  ).size;
  // Unknown means "banded safe but nothing was reachable" - use the
  // clean-verdict math, then cap hard below.
  const effectiveVerdict = verdict === "unknown" ? "safe" : verdict;

  const policy = CONFIDENCE_POLICY;
  let confidence: number = policy.start;
  confidence += dataRichSignals * policy.perDataRichCheck;
  confidence += Math.max(0, thinSignals) * policy.perThinCheck;
  confidence += (count("skipped") + noCertificate) * policy.perSkippedCheck;
  confidence -= count("error") * policy.perFailedCheck;
  confidence -= Math.min(
    policy.maxLimitations,
    limitations.length * policy.perLimitation,
  );

  if (effectiveVerdict === "safe") {
    confidence += lists.clean.length * policy.safe.perCleanList;
    confidence -= lists.missing * policy.safe.perMissingList;
  } else {
    confidence += lists.flagging * policy.risky.perFlaggingList;
    confidence -= Math.min(
      policy.risky.maxCleanLists,
      lists.clean.length * policy.risky.perCleanList,
    );
    confidence -= lists.missing * policy.risky.perMissingList;
  }

  confidence += modelAgreement * policy.modelAgreement;

  if (
    effectiveVerdict !== "safe" &&
    corroboratedRiskCategories >= policy.risky.corroboratedKinds
  ) {
    confidence += policy.risky.corroborated;
  }

  if (effectiveVerdict === "safe" && lists.clean.length === 0) {
    confidence -= policy.safe.noCleanList;
  }

  if (effectiveVerdict === "safe" && lists.missing > 0) {
    confidence = Math.min(
      confidence,
      lists.missing >= policy.caps.manyListsMissing
        ? policy.caps.safeListsMissing
        : policy.caps.safeOneListMissing,
    );
  }

  if (
    effectiveVerdict === "safe" &&
    staleVtAnalysisDays(signals, asOf) !== null
  ) {
    confidence = Math.min(confidence, policy.caps.safeStaleVirusTotal);
  }

  if (verdict === "unknown") {
    confidence = Math.min(confidence, policy.caps.unknown);
  }

  return clamp(
    confidence,
    policy.floor,
    effectiveVerdict === "safe" ? policy.safeCeiling : policy.riskyCeiling,
  );
}

const MALWARE_THREATS = new Set([
  "MALWARE",
  "UNWANTED_SOFTWARE",
  "POTENTIALLY_HARMFUL_APPLICATION",
]);

/** What the lists say a link does, as far as the advice depends on it. */
type ListedThreat = "phishing" | "skimming" | "malware";

/**
 * What the lists say the link does: "phishing" when any listing says so,
 * else "skimming" when one says it steals card details (a ThreatFox card
 * skimming indicator), else "malware" when one names malware or unwanted
 * software (a Google malware match, URLhaus, ThreatFox, a DBL or SURBL
 * malware listing), else null. Listings of other links on the site don't
 * count.
 */
function listedThreatKind(signals: SignalResults): ListedThreat | null {
  const kinds = new Set<ListedThreat>();
  for (const match of signals.googleSafeBrowsing.data?.matches ?? []) {
    const type = match.threatType.toUpperCase();
    if (type === "SOCIAL_ENGINEERING") kinds.add("phishing");
    if (MALWARE_THREATS.has(type)) kinds.add("malware");
  }
  for (const match of signals.threatFeeds.data?.matches ?? []) {
    if (isElsewhereOnHost(match)) continue;
    if (match.feed === "openphish" || /phish/i.test(match.detail)) {
      kinds.add("phishing");
    } else if (/skimming/i.test(match.detail)) {
      kinds.add("skimming");
    } else if (
      match.feed === "urlhaus" ||
      match.feed === "threatfox" ||
      /malware|botnet/i.test(match.detail)
    ) {
      kinds.add("malware");
    }
  }
  return (
    (["phishing", "skimming", "malware"] as const).find((kind) =>
      kinds.has(kind),
    ) ?? null
  );
}

function buildRecommendations(
  verdict: Verdict,
  {
    limitedCoverage,
    provisional,
    threat,
  }: {
    limitedCoverage: boolean;
    provisional: boolean;
    threat: ListedThreat | null;
  },
) {
  // Actions only: the verdict line already says what the result means.
  switch (verdict) {
    case "critical":
    case "malicious":
      // A skimmer steals the card you pay with; a malware site's danger is
      // what it makes you download. Neither is reported as phishing.
      if (threat === "skimming") {
        return [
          "Don't enter payment details on this site.",
          "If you already paid there, call your card issuer and watch your statement.",
        ];
      }
      return threat === "malware"
        ? [
            "Don't download or open anything from this site.",
            "Delete the message the link came in.",
            "If you already downloaded something from it, delete it unopened and run a malware scan.",
          ]
        : [
            "Don't enter passwords, payment details, or one-time codes on this site.",
            "Delete the message the link came in, or report it as phishing.",
            "If you already opened it, change any password you typed there and run a malware scan.",
          ];
    case "suspicious":
      return [
        "Confirm with the sender another way, such as a call or a message you start yourself.",
        "Don't download files from this site.",
      ];
    case "safe":
      // A provisional Safe already says "still check who sent it" in its
      // imperative; don't repeat it as the first thing to do.
      if (limitedCoverage) {
        return [
          "Re-scan later — some checks were limited this time.",
          "Be extra careful with shortened or urgent-sounding links.",
        ];
      }
      return provisional
        ? ["Be extra careful with shortened or urgent-sounding links."]
        : [
            "Still check who sent the link before you sign in or pay.",
            "Be extra careful with shortened or urgent-sounding links.",
          ];
    default:
      return [
        "Don't open it until the site responds and a re-scan finds nothing.",
        "Check the address for typos, or ask the sender to confirm it.",
      ];
  }
}

/** Most evidence named in the one-line summary. */
const SUMMARY_SUBJECT_LIMIT = 3;

/**
 * One plain sentence naming what drove the verdict, e.g. "7 VirusTotal
 * engines and URLhaus flagged this link." The reasons list carries the
 * detail; this line must not repeat the verdict word or the score.
 */
function buildSummary(
  verdict: Verdict,
  contributions: Contribution[],
  limitedCoverage: boolean,
) {
  const hasPositiveEvidence = contributions.some((item) => item.score > 0);

  if (verdict === "unknown") {
    return "The site didn't respond, so we couldn't look at the page itself.";
  }

  if (verdict === "safe") {
    if (hasPositiveEvidence) {
      return limitedCoverage
        ? "Only minor warning signs turned up, and some checks were limited."
        : "Only minor warning signs turned up.";
    }

    return limitedCoverage
      ? "No check flagged this link, but some checks were limited."
      : NOTHING_FLAGGED_SUMMARY;
  }

  // The line never names weaker evidence while it drops stronger: a sign
  // is named beside the sources when it outweighs the weakest source named
  // ("The link pattern model flagged this link." over a 28-point invalid
  // certificate), and whichever kind is strongest leads.
  const ranked = summarySubjects(contributions);
  const sources = ranked
    .filter((subject) => subject.kind === "source")
    .slice(0, SUMMARY_SUBJECT_LIMIT);
  const weakestSource = sources.at(-1)?.score ?? 0;
  const signs = ranked
    .filter(
      (subject) => subject.kind === "sign" && subject.score > weakestSource,
    )
    .slice(0, SUMMARY_SUBJECT_LIMIT);
  const named = (subjects: readonly Pick<Subject, "text">[]) =>
    formatList(subjects.flatMap((subject) => subject.text));
  const signsMake = `${named(signs)} ${signs.length === 1 ? "makes" : "make"}`;

  if (signs.length > 0 && sources.length > 0) {
    return ranked[0]?.kind === "sign"
      ? `${capitalize(signsMake)} this link look risky, and ${named(sources)} flagged it.`
      : `${capitalize(named(sources))} flagged this link, and ${signsMake} it look risky too.`;
  }
  if (sources.length > 0) {
    return `${capitalize(named(sources))} flagged this link.`;
  }
  return `${capitalize(signsMake)} this link look risky.`;
}

/**
 * The evidence the summary can name, one subject per group (the group's
 * highest-scoring wording), ranked by everything the group added.
 */
function summarySubjects(contributions: Contribution[]) {
  const byGroup = new Map<
    string,
    Pick<Subject, "text" | "kind"> & { score: number; top: number }
  >();

  for (const item of contributions) {
    if (item.score <= 0 || !item.subject) {
      continue;
    }

    const existing = byGroup.get(item.subject.group);
    const score = (existing?.score ?? 0) + item.score;
    byGroup.set(
      item.subject.group,
      !existing || item.score > existing.top
        ? {
            text: item.subject.text,
            kind: item.subject.kind,
            score,
            top: item.score,
          }
        : { ...existing, score },
    );
  }

  return [...byGroup.values()].sort((a, b) => b.score - a.score);
}

/**
 * Why confidence sits where it does. Only shortfalls and evidence earn a
 * line - a fully finished scan says nothing about coverage, because the
 * check count already shows under Details.
 */
function buildConfidenceReasons(
  signals: SignalResults,
  verdict: Verdict,
  limitations: string[],
) {
  const reasons: string[] = [];
  const { clean: cleanSources, flagging } = readMajorLists(signals);

  if (verdict === "unknown") {
    // The summary already says the site didn't respond; say only what the
    // reputation sources can and can't vouch for.
    if (cleanSources.length > 0) {
      reasons.push(
        `${formatList(cleanSources)} found nothing, but ${
          cleanSources.length === 1 ? "it can't" : "they can't"
        } vouch for the page itself.`,
      );
    }
  } else if (verdict === "safe") {
    reasons.push(
      cleanSources.length > 0
        ? `${countOf(cleanSources.length, "major reputation source")} found nothing.`
        : "This result leans on checks of the link itself more than on reputation sources.",
    );
  } else {
    if (flagging > 0) {
      reasons.push(
        `${countOf(flagging, "major reputation source")} independently flagged this link.`,
      );
    }
    if (cleanSources.length > 0) {
      // "other" only has a referent when the previous line named sources.
      reasons.push(
        `${countOf(
          cleanSources.length,
          flagging > 0
            ? "other major reputation source"
            : "major reputation source",
        )} found nothing, which lowers certainty.`,
      );
    }
  }

  const shortfalls = getCoverageShortfalls(signals);
  // Only Safe and Unknown have a ceiling for a missing list; a risky
  // verdict just loses points for it (`CONFIDENCE_POLICY`).
  const missingList =
    verdict === "safe" || verdict === "unknown" ? "capped" : "lowers";
  if (shortfalls.failed.length > 0) {
    reasons.push(
      `${formatList(shortfalls.failed)} didn't finish, which ${
        shortfalls.reputationFailed ? missingList : "lowers"
      } confidence.`,
    );
  }
  if (shortfalls.partial.length > 0) {
    reasons.push(
      `${formatList(shortfalls.partial)} only partly finished, which ${missingList} confidence.`,
    );
  }
  // An Unknown summary already explains why the live checks came back
  // empty; naming them again adds nothing.
  if (verdict !== "unknown" && shortfalls.limited.length > 0) {
    // True of a check that got part of an answer and of one that got none.
    reasons.push(
      `${formatList(shortfalls.limited)} didn't give a full answer.`,
    );
  }
  if (
    shortfalls.failed.length === 0 &&
    shortfalls.partial.length === 0 &&
    shortfalls.limited.length === 0 &&
    limitations.length > 0
  ) {
    reasons.push(
      "Some checks finished with caveats that slightly lower confidence.",
    );
  }

  if (signals.mlEnsemble.status === "success" && signals.mlEnsemble.data) {
    const { transformerModel, lexicalModel } = signals.mlEnsemble.data;
    if (transformerModel && transformerModel.label !== lexicalModel.label) {
      reasons.push(
        "The link pattern model and the structure checks disagreed, so that signal counts for less.",
      );
    } else if (transformerModel) {
      reasons.push("The link pattern model and the structure checks agreed.");
    }
  }

  return reasons.slice(0, 4);
}

const REPUTATION_SIGNALS: ReadonlySet<SignalName> = new Set([
  "virusTotal",
  "googleSafeBrowsing",
  "threatFeeds",
]);

/**
 * The checks that limited coverage, by label: `failed` didn't finish,
 * `partial` finished with warnings (worded like the coverage caveat), and
 * `limited` finished without a full answer (a "neutral" row).
 */
function getCoverageShortfalls(signals: SignalResults) {
  const failed: string[] = [];
  const partial: string[] = [];
  const limited: string[] = [];
  let reputationFailed = false;

  for (const name of signalNames) {
    const signal = signals[name];
    if (signal.status === "error" || signal.status === "pending") {
      failed.push(signalLabels[name]);
      reputationFailed ||= REPUTATION_SIGNALS.has(name);
      continue;
    }
    if (name === "threatFeeds" && signals.threatFeeds.data?.warnings.length) {
      partial.push(signalLabels[name]);
    } else if (
      getSignalSeverity(signal.status, signal.data, name) === "neutral"
    ) {
      limited.push(signalLabels[name]);
    }
  }

  return { failed, partial, limited, reputationFailed };
}

/** How VirusTotal, Google Safe Browsing and the threat feeds answered. */
function readMajorLists(signals: SignalResults) {
  const vt = signals.virusTotal.data;
  const gsb = signals.googleSafeBrowsing.data;
  const feeds = signals.threatFeeds.data;
  const clean: string[] = [];
  let flagging = 0;
  let missing = 0;

  if (!vt) missing += 1;
  else if (vt.malicious > 0 || vt.suspicious > 0) flagging += 1;
  else clean.push(signalLabels.virusTotal);

  if (!gsb) missing += 1;
  else if (gsb.matches.length > 0) flagging += 1;
  else clean.push(signalLabels.googleSafeBrowsing);

  // Feeds that answered in part count as missing even when one has a hit.
  if (!feeds || feeds.warnings.length > 0) missing += 1;
  // Set-aside platform listings are neither evidence nor a clean bill.
  else if (feeds.matches.length === 0 && !feeds.sharedPlatformListingsIgnored)
    clean.push(signalLabels.threatFeeds);
  if (feeds?.matches.some((match) => feedMatchWeight(match).quality === "high"))
    flagging += 1;

  return { clean, flagging, missing };
}

function getModelAgreement(signals: SignalResults) {
  const signal = signals.mlEnsemble;
  if (signal.status !== "success" || !signal.data) {
    return 0;
  }

  const share = CONFIDENCE_POLICY.modelAgreementShare;
  if (!signal.data.transformerModel) {
    return share.oneMember;
  }

  return signal.data.transformerModel.label === signal.data.lexicalModel?.label
    ? share.agree
    : share.disagree;
}

function countDataRichSignals(signals: SignalResults) {
  const feeds = signals.threatFeeds.data;
  return [
    signals.virusTotal.data,
    signals.mlEnsemble.data,
    signals.googleSafeBrowsing.data,
    feeds && (feeds.matches.length > 0 || feeds.warnings.length === 0),
    signals.ssl.data?.available,
    signals.whois.data?.available,
    signals.dns.data,
    signals.redirectChain.data?.reachable,
  ].filter(Boolean).length;
}

/** The word shown for a confidence figure; /about states these cut-offs. */
export function scoreToConfidenceLabel(
  confidence: number,
): ThreatInfo["confidenceLabel"] {
  if (confidence >= CONFIDENCE_POLICY.labels.high) {
    return "high";
  }

  if (confidence >= CONFIDENCE_POLICY.labels.moderate) {
    return "moderate";
  }

  return "low";
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}
