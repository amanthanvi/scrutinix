import { describe, expect, it, vi } from "vitest";

import {
  createPendingSignalResults,
  type SignalResults,
} from "@/lib/domain/types";
import { sanitizeHistoryEntry } from "@/lib/domain/runtime-safety";
import {
  bandSays,
  destinationNotice,
  getConfidenceReasons,
  getCoverageCaveat,
  getScoreBandText,
  getUnderlyingVerdictNote,
  getVerdictAnnouncement,
  getVerdictGuidance,
  getVerdictRecommendations,
  shareHeadline,
  NOTHING_FLAGGED_SUMMARY,
  shouldShowSharedSummary,
  shouldShowVerdictSummary,
  verdictWord,
} from "@/lib/domain/verdict-guidance";
import { buildThreatAssessment } from "@/lib/domain/verdict";
import { buildResult, settledSignals } from "@/tests/fixtures/analysis-result";
import {
  fixtureSignals,
  heuristicCriticalSignals,
} from "@/tests/fixtures/scenario-signals";

describe("destinationNotice", () => {
  it("only names a confirmed change of host", async () => {
    const signals = await fixtureSignals("long-hop.scrutinix.test");
    const url = "https://long-hop.scrutinix.test/";
    const data = signals.redirectChain.data!;
    const destination = new URL(data.finalUrl).hostname;
    expect(destinationNotice({ url, signals })?.join("")).toBe(
      `Ends at ${destination}. Threat lists check the original link.`,
    );
    expect(destinationNotice({ url: data.finalUrl, signals })).toBeNull();
    expect(destinationNotice({ url })).toBeNull();
    expect(
      getVerdictAnnouncement({ ...buildResult("safe"), url, signals }),
    ).toContain("Ends at " + destination);
    data.reachable = false;
    expect(destinationNotice({ url, signals })).toBeNull();
    data.reachable = true;
    data.hops.pop();
    expect(destinationNotice({ url, signals })?.join("")).toBe(
      "We couldn't confirm the final destination.",
    );
  });
});

describe("getVerdictGuidance", () => {
  it("tells the person what to do for every verdict", () => {
    expect(
      getVerdictGuidance(buildResult("critical", { score: 90 })),
    ).toMatchObject({
      imperative: "Don't open this link.",
      showScore: true,
      tone: "critical",
      confidenceNote: null,
    });
    expect(
      getVerdictGuidance(buildResult("malicious", { score: 73 })),
    ).toMatchObject({ imperative: "Don't open this link.", showScore: true });
    expect(
      getVerdictGuidance(buildResult("suspicious", { score: 40 })),
    ).toMatchObject({
      imperative: "Don't sign in or enter payment details here.",
      showScore: true,
    });
    expect(getVerdictGuidance(buildResult("safe")).imperative).toBe(
      "Looks safe to open.",
    );
    expect(getVerdictGuidance(buildResult("unknown"))).toMatchObject({
      imperative: "We couldn't check this link — treat it as unsafe.",
      showScore: false,
      tone: "unknown",
    });
    expect(
      getVerdictGuidance({ ...buildResult("error"), threatInfo: null }),
    ).toMatchObject({
      imperative: "The scan failed — try again.",
      showScore: false,
      tone: "error",
    });
  });

  it("hedges a Safe verdict it cannot fully stand behind", () => {
    const lowConfidence = buildResult("safe", { confidenceLabel: "low" });
    const moderate = buildResult("safe", { confidenceLabel: "moderate" });
    const partial = buildResult("safe", { partialFailure: true });
    const minorSigns = buildResult("safe", { hasPositiveEvidence: true });

    for (const result of [lowConfidence, moderate, partial, minorSigns]) {
      expect(getVerdictGuidance(result).imperative).toBe(
        "Probably safe — still check who sent it.",
      );
    }
  });
});

describe("what a band can say", () => {
  // A scan's band holds the room its tallest outcome takes, so a verdict
  // lands without moving the page; Look-alike and Unconfirmed only while the
  // link's address check leaves them possible. Each list must be exactly
  // what the band can show: a missing entry could outgrow the room, a stale
  // one holds room for nothing.
  it("lists every word, instruction, and note each band can show, by where the address check stands", async () => {
    const confirmed = await fixtureSignals("critical.scrutinix.test");
    const sorted = (values: Iterable<string>) => [...new Set(values)].sort();
    for (const lookAlike of [false, true]) {
      for (const unconfirmed of [false, true]) {
        const seen = {
          words: [] as string[],
          imperatives: [] as string[],
          notes: [] as string[],
        };
        for (const verdict of [
          "safe",
          "suspicious",
          "malicious",
          "critical",
          "unknown",
          "error",
        ] as const) {
          for (const signals of [settledSignals(), confirmed]) {
            for (const confidenceLabel of [
              "high",
              "moderate",
              "low",
            ] as const) {
              for (const hasPositiveEvidence of [false, true]) {
                // Every result the address check's state still allows.
                for (const impersonates of lookAlike
                  ? [null, "paypal.com"]
                  : [null]) {
                  for (const addressUnchecked of unconfirmed
                    ? [false, true]
                    : [false]) {
                    const result = {
                      ...buildResult(verdict, {
                        confidenceLabel,
                        hasPositiveEvidence,
                        signals,
                      }),
                      impersonates,
                      addressUnchecked,
                    };
                    const guidance = getVerdictGuidance(result);
                    seen.words.push(verdictWord(result));
                    seen.imperatives.push(guidance.imperative);
                    if (guidance.confidenceNote) {
                      // A note only ever takes the score's place.
                      expect(guidance.showScore).toBe(false);
                      seen.notes.push(guidance.confidenceNote);
                    }
                  }
                }
              }
            }
          }
        }
        const says = bandSays({ lookAlike, unconfirmed });
        const at = JSON.stringify({ lookAlike, unconfirmed });
        for (const group of ["words", "imperatives", "notes"] as const) {
          expect(sorted(seen[group]), `${group} ${at}`).toEqual(
            sorted(says[group]),
          );
        }
      }
    }
  });
});

describe("getVerdictAnnouncement", () => {
  it("states the verdict, score, and instruction", () => {
    expect(
      getVerdictAnnouncement(buildResult("malicious", { score: 73 })),
    ).toBe(
      "Result for example.com: Malicious, 73 out of 100. Don't open this link.",
    );
  });

  it("omits the score when it would mislead", () => {
    expect(getVerdictAnnouncement(buildResult("unknown"))).toBe(
      "Result for example.com: Unknown. We couldn't check this link — treat it as unsafe.",
    );
    expect(
      getVerdictAnnouncement({ ...buildResult("error"), threatInfo: null }),
    ).toBe("Result for example.com: Error. The scan failed — try again.");
  });
});

describe("score helpers", () => {
  it("names the band a score falls in", () => {
    expect(getScoreBandText(0)).toBe("Safe band 0–24");
    expect(getScoreBandText(24)).toBe("Safe band 0–24");
    expect(getScoreBandText(25)).toBe("Suspicious band 25–54");
    expect(getScoreBandText(73)).toBe("Malicious band 55–79");
    expect(getScoreBandText(80)).toBe("Critical band 80–100");
  });
});

describe("getCoverageCaveat", () => {
  it("adds nothing to Unknown when every check ran in full", () => {
    // The D7 bug: Unknown showed "Based on 8/8 resolved signals."
    expect(
      getCoverageCaveat(buildResult("unknown", { partialFailure: true })),
    ).toBeNull();
  });

  it("lists several limits with correct agreement", () => {
    const signals = settledSignals();
    signals.virusTotal = {
      status: "error",
      data: null,
      error: "timeout",
      durationMs: 5_000,
    };
    signals.googleSafeBrowsing = {
      status: "error",
      data: null,
      error: "quota",
      durationMs: 5,
    };
    signals.whois = {
      status: "skipped",
      data: null,
      error: "IP targets have no registration record.",
      durationMs: 0,
    };
    signals.threatFeeds = {
      status: "success",
      data: {
        checkedAt: "",
        matches: [],
        observations: [],
        warnings: ["SURBL is unavailable."],
      },
      error: null,
      durationMs: 9,
    };

    expect(getCoverageCaveat(buildResult("suspicious", { signals }))).toBe(
      "VirusTotal and Google Safe Browsing didn't finish; Threat Feeds only partly finished; Domain Registration doesn't apply to this link.",
    );

    signals.dns = {
      status: "skipped",
      data: null,
      error: "IP targets have no DNS zone.",
      durationMs: 0,
    };
    expect(getCoverageCaveat(buildResult("suspicious", { signals }))).toMatch(
      /Domain Registration and DNS Profile don't apply to this link\.$/,
    );
  });

  it("names a stale VirusTotal analysis, aged at scan time", () => {
    const completedAt = Date.parse("2026-10-06T00:00:01.000Z");
    const daysBefore = (days: number) =>
      new Date(completedAt - days * 24 * 60 * 60 * 1000).toISOString();
    const withAnalysisDate = (lastAnalysisDate: string) => {
      const signals = settledSignals();
      signals.virusTotal = {
        status: "success",
        data: {
          malicious: 0,
          suspicious: 0,
          harmless: 40,
          undetected: 20,
          timeout: 0,
          results: [],
          permalink: "https://www.virustotal.com/gui/url/x",
          lastAnalysisDate,
        },
        error: null,
        durationMs: 20,
      };
      return signals;
    };

    expect(
      getCoverageCaveat(
        buildResult("safe", { signals: withAnalysisDate(daysBefore(90)) }),
      ),
    ).toBe("VirusTotal's analysis is 90 days old.");
    // Fresh at scan time stays fresh, however long ago the scan was: a
    // reopened history entry must not gain a caveat its verdict never had.
    vi.useFakeTimers({ now: Date.parse("2027-03-01T00:00:00.000Z") });
    try {
      expect(
        getCoverageCaveat(
          buildResult("safe", { signals: withAnalysisDate(daysBefore(10)) }),
        ),
      ).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("stays silent for Error, whose verdict line already says it failed", () => {
    const signals = settledSignals();
    signals.dns = { status: "error", data: null, error: "x", durationMs: 1 };
    expect(getCoverageCaveat(buildResult("error", { signals }))).toBeNull();
  });
});

describe("critical guidance", () => {
  it("keeps the known-threat clause when a reputation source confirmed it", async () => {
    const withGsb = await heuristicCriticalSignals();
    withGsb.googleSafeBrowsing = {
      status: "success",
      error: null,
      durationMs: 5,
      data: {
        checkedAt: "",
        matches: [
          {
            threatType: "SOCIAL_ENGINEERING",
            platformType: "ANY_PLATFORM",
            threatEntryType: "URL",
          },
        ],
      },
    };
    const withFeed = await heuristicCriticalSignals();
    withFeed.threatFeeds.data?.matches.push({
      feed: "openphish",
      matchedUrl: "https://example.com/",
      detail: "lists this exact link as phishing",
      confidence: "high",
      matchType: "url",
    });

    for (const signals of [withGsb, withFeed]) {
      const result = { ...buildThreatAssessment(signals), signals };
      expect(result.verdict).toBe("critical");
      expect(getVerdictGuidance(result).imperative).toBe(
        "Don't open this link — it's a known threat.",
      );
    }
  });
});

describe("shouldShowVerdictSummary", () => {
  it("hides the summary only for a clean, fully covered Safe", () => {
    const summary = "Something worth saying.";
    expect(shouldShowVerdictSummary(buildResult("safe", { summary }))).toBe(
      false,
    );
    expect(
      shouldShowVerdictSummary(
        buildResult("safe", { summary, limitations: ["VirusTotal: timeout"] }),
      ),
    ).toBe(true);
    expect(
      shouldShowVerdictSummary(
        buildResult("safe", { summary, partialFailure: true }),
      ),
    ).toBe(true);
    expect(
      shouldShowVerdictSummary(
        buildResult("safe", { summary, hasPositiveEvidence: true }),
      ),
    ).toBe(true);
    for (const verdict of [
      "malicious",
      "suspicious",
      "unknown",
      "critical",
    ] as const) {
      expect(shouldShowVerdictSummary(buildResult(verdict, { summary }))).toBe(
        true,
      );
    }
  });

  it("leaves the clean fixture's summary to the imperative", async () => {
    const result = {
      ...buildResult("safe"),
      ...buildThreatAssessment(await fixtureSignals("example.com")),
    };
    expect(result.verdict).toBe("safe");
    expect(result.threatInfo?.summary).toBe("No check flagged this link.");
    expect(shouldShowVerdictSummary(result)).toBe(false);
  });
});

describe("shouldShowSharedSummary", () => {
  const clean = {
    confidence: "high",
    clean: true,
    partial: false,
    confirmed: false,
  } as const;

  it("drops only a clean summary the band already says", () => {
    const safe = {
      verdict: "safe" as const,
      summary: NOTHING_FLAGGED_SUMMARY,
      basis: clean,
    };
    expect(shouldShowSharedSummary(safe, null)).toBe(false);
    // A look-alike's note opens with the same words.
    expect(shouldShowSharedSummary(safe, "paypal.com")).toBe(false);
    // Anything the band doesn't already say stays.
    expect(
      shouldShowSharedSummary(
        {
          ...safe,
          summary: "No check flagged this link, but some checks were limited.",
        },
        null,
      ),
    ).toBe(true);
    for (const basis of [
      undefined,
      { ...clean, confidence: "moderate" as const },
      { ...clean, partial: true },
    ]) {
      expect(shouldShowSharedSummary({ ...safe, basis }, null)).toBe(true);
    }
    expect(shouldShowSharedSummary({ ...safe, verdict: "unknown" }, null)).toBe(
      true,
    );
    expect(shouldShowSharedSummary({ ...safe, summary: "" }, null)).toBe(false);
  });
});

describe("look-alike hedging (presentation only)", () => {
  it("turns a look-alike Safe neutral and action-only, its score kept for the details", () => {
    const safe = buildResult("safe", { score: 4, confidenceLabel: "high" });
    expect(getVerdictGuidance(safe)).toMatchObject({
      imperative: "Looks safe to open.",
      showScore: true,
      tone: "safe",
      confidenceNote: null,
    });
    expect(getVerdictGuidance({ ...safe, impersonates: "paypal.com" })).toEqual(
      {
        // The owner fact is said once, by the anatomy: not here.
        imperative: "Don't sign in or enter details here.",
        // A low score beside "Look-alike" would reassure; the details state it.
        showScore: false,
        tone: "suspicious",
        confidenceNote: "No check flagged it, but the name is misleading.",
      },
    );
  });

  it("shows a look-alike Safe as Look-alike, and every other result as its verdict", () => {
    expect(verdictWord({ verdict: "safe", impersonates: "paypal.com" })).toBe(
      "Look-alike",
    );
    expect(verdictWord({ verdict: "safe", impersonates: null })).toBe("Safe");
    expect(
      verdictWord({ verdict: "unknown", impersonates: "paypal.com" }),
    ).toBe("Unknown");
    expect(
      verdictWord({ verdict: "malicious", impersonates: "paypal.com" }),
    ).toBe("Malicious");
  });

  it("names the imitated site in a share title", () => {
    const lookAlike = { verdict: "safe" as const, impersonates: "paypal.com" };
    expect(shareHeadline(lookAlike)).toBe("Look-alike of paypal.com");
    expect(shareHeadline({ verdict: "malicious", impersonates: null })).toBe(
      "Malicious",
    );
  });

  it("never says nothing was flagged when a check found something", () => {
    // One VirusTotal engine can leave a link Safe at 12: true minor evidence.
    const minor = buildResult("safe", {
      score: 12,
      confidenceLabel: "moderate",
      hasPositiveEvidence: true,
    });
    const lookAlike = { ...minor, impersonates: "paypal.com" };
    expect(getUnderlyingVerdictNote(lookAlike)).toBe(
      "On their own, the checks scored it Safe, 12 out of 100.",
    );
    expect(getVerdictGuidance(lookAlike).confidenceNote).toBe(
      "The checks found nothing serious, but the name is misleading.",
    );
    // A shared snapshot carries no evidence either way.
    expect(
      getVerdictGuidance({
        verdict: "safe",
        threatInfo: null,
        impersonates: "paypal.com",
      }).confidenceNote,
    ).toBe("The checks found nothing serious, but the name is misleading.");
  });

  it("states a look-alike Safe's own verdict and score in the details only", () => {
    const safe = buildResult("safe", { score: 4, confidenceLabel: "high" });
    expect(
      getUnderlyingVerdictNote({ ...safe, impersonates: "paypal.com" }),
    ).toBe(
      "No check flagged it: on their own, the checks scored it Safe, 4 out of 100.",
    );
    expect(
      getUnderlyingVerdictNote({ ...safe, impersonates: null }),
    ).toBeNull();
    expect(
      getUnderlyingVerdictNote({
        ...buildResult("suspicious", { score: 40 }),
        impersonates: "paypal.com",
      }),
    ).toBeNull();
  });

  it("leaves every other instruction alone", () => {
    for (const verdict of ["unknown", "suspicious", "malicious"] as const) {
      const result = buildResult(verdict, { score: 60 });
      expect(
        getVerdictGuidance({ ...result, impersonates: "paypal.com" }),
      ).toEqual(getVerdictGuidance(result));
    }
  });

  it("states the owner in the announcement, which has no anatomy line", () => {
    const safe = buildResult("safe", { score: 4, confidenceLabel: "high" });
    expect(
      getVerdictAnnouncement({
        ...safe,
        url: "https://paypal.com.secure-login.xyz/",
        impersonates: "paypal.com",
        registeredDomain: "secure-login.xyz",
      }),
    ).toBe(
      "Result for paypal.com.secure-login.xyz: Look-alike. Don't sign in or enter details here. This link belongs to secure-login.xyz, not paypal.com.",
    );
    expect(
      getVerdictAnnouncement({
        ...buildResult("unknown"),
        url: "https://paypal.com.secure-login.xyz/",
        impersonates: "paypal.com",
        registeredDomain: "secure-login.xyz",
      }),
    ).toBe(
      "Result for paypal.com.secure-login.xyz: Unknown. We couldn't check this link — treat it as unsafe. This link belongs to secure-login.xyz, not paypal.com.",
    );
  });

  it("hedges What to do, never permitting a sign-in after a sender check", () => {
    const safe = buildResult("safe", { score: 4, confidenceLabel: "high" });
    const hedged = getVerdictRecommendations({
      ...safe,
      impersonates: "paypal.com",
    });
    expect(hedged).toEqual([
      "Don't sign in, pay, or enter codes on this site.",
      "To reach paypal.com, type its address yourself or use its app.",
    ]);
    expect(getVerdictRecommendations(safe)).toEqual(
      safe.threatInfo?.recommendations ?? [],
    );
    const malicious = buildResult("malicious", { score: 70 });
    expect(
      getVerdictRecommendations({ ...malicious, impersonates: "paypal.com" }),
    ).toEqual(malicious.threatInfo?.recommendations ?? []);
  });

  it("qualifies a look-alike Safe's confidence reasons", () => {
    const safe = buildResult("safe", { score: 4, confidenceLabel: "high" });
    expect(
      getConfidenceReasons({ ...safe, impersonates: "paypal.com" }).at(-1),
    ).toBe(
      "Confidence covers reputation only; the address still imitates paypal.com.",
    );
    expect(getConfidenceReasons(safe)).toEqual(
      safe.threatInfo?.confidenceReasons ?? [],
    );
  });
});

describe("legacy records and the coverage caveat", () => {
  const legacy = (verdict: string) =>
    sanitizeHistoryEntry({
      id: "legacy",
      url: "https://example.com/",
      verdict,
      signals: {},
      metadata: { scanId: "legacy" },
      savedAt: "2026-01-01T00:00:00.000Z",
    });

  it("says nothing about checks that finished but were never stored", () => {
    for (const verdict of ["safe", "suspicious"]) {
      const entry = legacy(verdict);
      expect(entry).not.toBeNull();
      expect(getCoverageCaveat(entry!)).toBeNull();
    }
  });

  it("still names checks that really failed with a provider message", () => {
    const signals = createPendingSignalResults();
    for (const name of Object.keys(signals) as Array<keyof SignalResults>) {
      signals[name] = {
        status: "error",
        data: null,
        error: "Provider timed out",
        durationMs: 10,
      };
    }
    expect(
      getCoverageCaveat(buildResult("suspicious", { signals, score: 30 })),
    ).toMatch(/didn't finish/);
  });
});

describe("the verdict band's because line", () => {
  it("yields to the questions and rows so one fact is stated once", () => {
    const result = buildResult("malicious", {
      score: 70,
      summary: "7 VirusTotal engines flagged this link.",
    });
    expect(shouldShowVerdictSummary(result)).toBe(true);
    expect(shouldShowVerdictSummary(result, true)).toBe(false);
  });
});

describe("an address the look-alike check couldn't reach (presentation only)", () => {
  const safe = buildResult("safe", { score: 4, confidenceLabel: "high" });
  const unchecked = { ...safe, addressUnchecked: true };

  it("shows a Safe it couldn't check as Unconfirmed: neutral, no score, why", () => {
    expect(verdictWord(unchecked)).toBe("Unconfirmed");
    expect(getVerdictGuidance(unchecked)).toEqual({
      imperative: "Check the link's address before you open it.",
      showScore: false,
      tone: "unknown",
      confidenceNote:
        "We couldn't check whether this address imitates another site.",
    });
    // The stored verdict and score are untouched, and stated in the details.
    expect(unchecked.verdict).toBe("safe");
    expect(getUnderlyingVerdictNote(unchecked)).toBe(
      "No check flagged it: on their own, the checks scored it Safe, 4 out of 100.",
    );
    expect(getConfidenceReasons(unchecked).at(-1)).toBe(
      "Confidence covers reputation only; we couldn't check whether the address imitates another site.",
    );
  });

  it("changes no other verdict, and yields to a known look-alike", () => {
    for (const verdict of [
      "suspicious",
      "malicious",
      "critical",
      "unknown",
      "error",
    ] as const) {
      const result = buildResult(verdict, { score: 60 });
      expect(verdictWord({ ...result, addressUnchecked: true })).toBe(
        verdictWord(result),
      );
      expect(getVerdictGuidance({ ...result, addressUnchecked: true })).toEqual(
        getVerdictGuidance(result),
      );
      expect(
        getVerdictAnnouncement({ ...result, addressUnchecked: true }),
      ).toBe(getVerdictAnnouncement(result));
    }
    expect(verdictWord({ ...unchecked, impersonates: "paypal.com" })).toBe(
      "Look-alike",
    );
  });
});
