import { describe, expect, it } from "vitest";

import { sanitizeHistoryEntry } from "@/lib/domain/runtime-safety";
import { getSignalSeverity } from "@/lib/domain/signal-severity";
import { getSummaryQuestions } from "@/lib/domain/summary-questions";
import {
  buildThreatAssessment,
  CONFIDENCE_POLICY,
  getScoredSignals,
  withScoredSignals,
} from "@/lib/domain/verdict";
import { redirectsOverHttp } from "@/lib/domain/redirects";
import {
  getCoverageCaveat,
  getVerdictGuidance,
} from "@/lib/domain/verdict-guidance";
import {
  cleanSignals,
  failedSignal,
  skippedSignal,
  withDomainAge,
  withLureRedirect,
} from "@/tests/fixtures/lure-signals";
import { fixtureSignals } from "@/tests/fixtures/scenario-signals";
import {
  dns,
  feed,
  gsb,
  ml,
  noCertificate,
  page,
  redirect,
  ssl,
  vt,
  whois,
} from "@/tests/fixtures/signal-edits";
import {
  createPendingSignalResults,
  type ClassificationFinding,
  type SignalResults,
} from "@/lib/domain/types";

function markUnreachable(signals: SignalResults) {
  noCertificate()(signals);
  redirect({ reachable: false, terminalStatus: null })(signals);
}

describe("a plain-HTTP link with no certificate in its path", () => {
  it("counts the certificate check as one that didn't apply, never as lost coverage", async () => {
    const signals = await fixtureSignals("example.com");
    noCertificate({
      noHttps: true,
      observations: [
        "This link never moves to HTTPS, so there's no certificate to check.",
      ],
    })(signals);
    // /about's arithmetic: the cell says "didn't apply", so it adds what a
    // check that didn't apply adds, not what a certificate we couldn't read
    // does. A listed link, so Safe's 97% ceiling can't hide the difference.
    const confidenceWith = (noHttps: boolean) => {
      const listed = structuredClone(signals);
      gsb("MALWARE")(listed);
      listed.ssl.data!.noHttps = noHttps;
      return buildThreatAssessment(listed).threatInfo?.confidence ?? Number.NaN;
    };
    const { perSkippedCheck, perThinCheck, perLimitation } = CONFIDENCE_POLICY;
    expect(confidenceWith(true) - confidenceWith(false)).toBeCloseTo(
      perSkippedCheck - (perThinCheck - perLimitation),
      5,
    );

    const { verdict, threatInfo } = buildThreatAssessment(signals);
    expect(verdict).toBe("safe");
    expect(threatInfo?.limitations).toEqual([]);
    expect(threatInfo?.confidenceReasons.join(" ")).not.toMatch(/TLS/);
    expect(getCoverageCaveat({ verdict, signals })).toBeNull();
  });
});

describe("buildThreatAssessment", () => {
  it("does not treat redirect-budget exhaustion after HTTP responses as an unreachable host", () => {
    const signals = createPendingSignalResults();
    markUnreachable(signals);
    const terminalError =
      "We stopped after opening 5 addresses; the last one still redirected.";
    redirect({
      finalUrl: "http://loop.example/hop-4",
      totalHops: 5,
      reachable: false,
      terminalStatus: 302,
      terminalError,
      hops: Array.from({ length: 5 }, (_, index) => ({
        url: `http://loop.example/hop-${index}`,
        status: 302,
        location: `http://loop.example/hop-${index + 1}`,
      })),
      observations: [terminalError],
    })(signals);

    const result = buildThreatAssessment(signals);

    expect(result.verdict).toBe("safe");
    expect(result.threatInfo?.summary).not.toMatch(/didn't respond/i);
    expect(result.threatInfo?.limitations).toContain(
      `Redirect Chain: ${terminalError}`,
    );
  });

  it("never downgrades a positive verdict to unknown for a dead host", () => {
    const signals = createPendingSignalResults();
    markUnreachable(signals);
    feed({ feed: "urlhaus", confidence: "high" })(signals);

    expect(buildThreatAssessment(signals).verdict).toBe("malicious");
  });

  it("does not convict a shared host on listings of its other URLs", () => {
    // Production regression: github.com/vercel/next.js scanned as critical.
    const shared = createPendingSignalResults();
    feed(
      { feed: "urlhaus", matchType: "host" },
      { feed: "threatfox", matchType: "host", listedElsewhereOnHost: true },
    )(shared);
    const result = buildThreatAssessment(shared);
    expect(result.verdict).toBe("suspicious");
    expect(result.threatInfo?.score).toBe(50);
  });

  it("counts exact feed evidence, but not hostname fallbacks, as high-confidence support", () => {
    const exact = createPendingSignalResults();
    gsb("SOCIAL_ENGINEERING")(exact);
    feed({ feed: "urlhaus", confidence: "high" })(exact);

    const hostLevel = createPendingSignalResults();
    gsb("SOCIAL_ENGINEERING")(hostLevel);
    feed({ feed: "urlhaus", matchType: "host" })(hostLevel);

    const exactResult = buildThreatAssessment(exact);
    const hostResult = buildThreatAssessment(hostLevel);

    expect(exactResult.threatInfo?.confidence).toBeCloseTo(
      (hostResult.threatInfo?.confidence ?? 0) + 0.16,
    );
    expect(exactResult.threatInfo?.confidenceReasons.join(" ")).toMatch(
      /2 major reputation sources independently flagged this link/,
    );
    expect(hostResult.threatInfo?.confidenceReasons.join(" ")).toMatch(
      /1 major reputation source independently flagged this link/,
    );
  });

  it("offsets weak heuristic-only positives with exculpatory evidence", () => {
    const signals = createPendingSignalResults();
    vt({ harmless: 70 })(signals);
    whois(4_000)(signals);
    ml("risky", 0.5)(signals);

    const result = buildThreatAssessment(signals);

    // risky ML alone contributes 8; -10 (VT harmless) and -8 (domain age)
    // pull the total to the floor.
    expect(result.verdict).toBe("safe");
    expect(result.threatInfo?.score).toBe(0);
    expect(result.threatInfo?.reasons.join(" ")).toMatch(
      /rate this URL harmless.*10 years of registration history/,
    );
  });

  it("scores cross-domain redirects and credential-harvesting page content", () => {
    const signals = createPendingSignalResults();
    redirect({
      finalUrl: "https://landing.evil/login",
      totalHops: 1,
      hops: [
        {
          url: "https://short.example/x",
          status: 302,
          location: "https://landing.evil/login",
        },
        { url: "https://landing.evil/login", status: 200 },
      ],
      content: {
        title: "Account Login",
        crossOriginFormHosts: ["collector.other"],
        crossOriginPasswordFormHosts: ["collector.other"],
        passwordInputCount: 1,
        iframeCount: 0,
        hiddenIframeCount: 0,
        obfuscationHints: ["eval() call", "atob() base64 decoding"],
        metaRefreshTarget: null,
      },
    })(signals);

    const result = buildThreatAssessment(signals);

    // 14 (cross-domain) + 20 (cross-origin credential form) + 10 (obfuscation)
    expect(result.threatInfo?.score).toBe(44);
    expect(result.verdict).toBe("suspicious");
    expect(result.threatInfo?.reasons.join(" ")).toMatch(
      /crosses domains.*short\.example.*landing\.evil/,
    );
    expect(result.threatInfo?.reasons.join(" ")).toMatch(
      /submits its form to a different domain \(collector\.other\)/,
    );
  });

  it("judges every age as of the evidence time it is given", () => {
    // A cache hit re-derives the verdict at the original check time, so
    // it reads exactly as the scan it repeats.
    const DAY = 24 * 60 * 60 * 1000;
    const checkedAt = Date.parse("2026-10-06T09:00:00.000Z");
    const signals = createPendingSignalResults();
    const daysBefore = (days: number) =>
      new Date(checkedAt - days * DAY).toISOString();
    vt({ harmless: 40, lastAnalysisDate: daysBefore(29) })(signals);
    whois(10)(signals);
    ssl({ validFrom: daysBefore(2) })(signals);

    const asChecked = buildThreatAssessment(signals, checkedAt);
    expect(asChecked.threatInfo?.reasons.join(" ")).toMatch(/phishing setup/);
    expect(asChecked.threatInfo?.limitations.join(" ")).not.toMatch(
      /VirusTotal analysis from/,
    );
    // The same evidence judged 6 days later: the analysis has gone stale
    // and the certificate (8 days old) is no longer brand-new.
    const later = buildThreatAssessment(signals, checkedAt + 6 * DAY);
    expect(later.threatInfo?.reasons.join(" ")).not.toMatch(/phishing setup/);
    expect(later.threatInfo?.limitations.join(" ")).toMatch(
      /VirusTotal analysis from 35 days ago/,
    );
  });
});

describe("verdict copy", () => {
  /** Every user-facing string a result carries. */
  function allCopy(signals: SignalResults) {
    const info = buildThreatAssessment(signals).threatInfo;
    return [
      info?.summary ?? "",
      ...(info?.reasons ?? []),
      ...(info?.confidenceReasons ?? []),
      ...(info?.recommendations ?? []),
      ...(info?.limitations ?? []),
    ];
  }

  it("names the evidence in the summary instead of category jargon", () => {
    const signals = createPendingSignalResults();
    vt({ malicious: 7, suspicious: 2 })(signals);
    feed({
      feed: "urlhaus",
      detail: "lists this link as a malware download",
      confidence: "high",
    })(signals);

    const info = buildThreatAssessment(signals).threatInfo;

    // The D3 bug: "Malicious risk based on Reputation signals."
    expect(info?.summary).toBe(
      "7 VirusTotal engines and URLhaus flagged this link.",
    );
    expect(info?.reasons).toContain(
      "URLhaus lists this link as a malware download.",
    );
  });

  it("names warning signs when no reputation source flagged the link", () => {
    const signals = createPendingSignalResults();
    ssl({ validationState: "untrusted", selfSigned: true })(signals);

    const info = buildThreatAssessment(signals).threatInfo;

    expect(info?.summary).toBe(
      "An untrusted certificate makes this link look risky.",
    );
  });

  it("names a warning sign that outweighs every source that flagged the link", () => {
    // expired.badssl.com in production: an invalid certificate (28) and a
    // risky link pattern reading (11) read only "The link pattern model
    // flagged this link."
    const signals = createPendingSignalResults();
    ssl({ validationState: "invalid" })(signals);
    ml("risky", 0.7)(signals);

    expect(buildThreatAssessment(signals).threatInfo?.summary).toBe(
      "An invalid certificate makes this link look risky, and the structure checks flagged it.",
    );

    // A stronger source leads, but the certificate (28) still outweighs
    // the structure checks (about 11), so it isn't dropped while the
    // weaker source is named.
    gsb("MALWARE")(signals);
    const listed = buildThreatAssessment(signals).threatInfo;
    expect(listed?.summary).toBe(
      "Google Safe Browsing and the structure checks flagged this link, and an invalid certificate makes it look risky too.",
    );

    // A source that outweighs the signs still leads alone, by everything
    // it added: 1 malicious (12) and 2 suspicious (8) engines outweigh a
    // 15-point domain age.
    const ranked = cleanSignals();
    vt({ malicious: 1, suspicious: 2 })(ranked);
    withDomainAge(ranked, 10);
    const assessment = buildThreatAssessment(ranked);
    expect(assessment.verdict).toBe("suspicious");
    expect(assessment.threatInfo?.summary).toBe(
      "1 VirusTotal engine flagged this link.",
    );
  });

  it("credits only the pattern member that flagged the link", () => {
    const member = (label: ClassificationFinding["label"]) => ({
      label,
      score: 0.8,
      reasons: [],
      model: "fixture",
    });
    const summaryFor = (
      model: ClassificationFinding["label"] | null,
      structure: ClassificationFinding["label"],
      listed = false,
    ) => {
      const signals = createPendingSignalResults();
      ml("malicious", 0.8, {
        transformerModel: model && member(model),
        lexicalModel: member(structure),
      })(signals);
      if (listed) gsb("MALWARE")(signals);
      const info = buildThreatAssessment(signals).threatInfo;
      return [info?.summary, info?.reasons.at(listed ? 1 : 0)];
    };

    // https://1.2.3.4:8443/x.sh: the model reads it as normal, or never ran.
    for (const model of ["benign", null] as const) {
      expect(summaryFor(model, "malicious")).toEqual([
        "The structure checks flagged this link.",
        "The structure checks flagged this link as malicious.",
      ]);
    }
    expect(summaryFor("malicious", "benign")).toEqual([
      "The link pattern model flagged this link.",
      "The link pattern model flagged this link as malicious.",
    ]);
    expect(summaryFor("malicious", "risky")).toEqual([
      "The link pattern model and the structure checks flagged this link.",
      "The link pattern model and the structure checks flagged this link as malicious.",
    ]);
    // One list, never "A and B and C".
    expect(summaryFor("malicious", "risky", true)[0]).toBe(
      "Google Safe Browsing, the link pattern model, and the structure checks flagged this link.",
    );
  });

  it("names a sign only as far as the check saw it, in the singular", () => {
    /** A redirect to another site whose page holds these frames. */
    const framed = (iframeCount: number, hiddenIframeCount: number) => {
      const signals = cleanSignals();
      withDomainAge(signals, 10);
      withLureRedirect(signals);
      Object.assign(signals.redirectChain.data!.content!, {
        iframeCount,
        hiddenIframeCount,
      });
      signals.redirectChain.data!.hops = [
        {
          url: "https://short.example/a",
          status: 302,
          location: "https://lure.example/landing",
        },
        { url: "https://lure.example/landing", status: 200 },
      ];
      signals.redirectChain.data!.finalUrl = "https://lure.example/landing";
      return signals;
    };
    // Three ordinary video embeds: nothing is hidden.
    expect(buildThreatAssessment(framed(3, 0)).threatInfo?.summary).toBe(
      "A domain less than a month old, a redirect to a different site, and a page with 3 embedded frames make this link look risky.",
    );
    expect(buildThreatAssessment(framed(2, 2)).threatInfo?.summary).toBe(
      "A domain less than a month old, a redirect to a different site, and a page with 2 hidden frames make this link look risky.",
    );

    // Alone beside a source, the sign takes a singular verb.
    const lone = createPendingSignalResults();
    vt({ malicious: 1 })(lone);
    ml("risky", 0.42)(lone);
    page({ iframeCount: 1, hiddenIframeCount: 1 })(lone);
    expect(buildThreatAssessment(lone).threatInfo?.summary).toBe(
      "1 VirusTotal engine and the structure checks flagged this link, and a page with 1 hidden frame makes it look risky too.",
    );

    // Punycode is only how the name is written: no check found a look-alike.
    const punycode = framed(0, 0);
    dns("The hostname uses punycode encoding.")(punycode);
    const summary = buildThreatAssessment(punycode).threatInfo?.summary;
    expect(summary).toContain("a name written in punycode");
    expect(summary).not.toMatch(/look-alike/i);
  });

  it("tailors what to do to the threat the lists name", () => {
    const listedFor = (...threatTypes: string[]) => {
      const signals = createPendingSignalResults();
      gsb(...threatTypes)(signals);
      return buildThreatAssessment(signals).threatInfo?.recommendations ?? [];
    };

    // testsafebrowsing's malware and unwanted-software pages were told to
    // report them as phishing.
    for (const type of ["MALWARE", "UNWANTED_SOFTWARE"]) {
      const malware = listedFor(type);
      expect(malware).toContain(
        "Don't download or open anything from this site.",
      );
      expect(malware.join(" ")).not.toMatch(/phishing|password/i);
    }
    expect(listedFor("SOCIAL_ENGINEERING")).toContain(
      "Delete the message the link came in, or report it as phishing.",
    );
    // Phishing and malware together: the phishing advice, which already
    // ends with a malware scan.
    expect(listedFor("MALWARE", "SOCIAL_ENGINEERING")).toContain(
      "Delete the message the link came in, or report it as phishing.",
    );

    // A URLhaus listing of this link is malware distribution.
    const feedHit = createPendingSignalResults();
    feed({ feed: "urlhaus", confidence: "high" })(feedHit);
    expect(
      buildThreatAssessment(feedHit).threatInfo?.recommendations,
    ).toContain("Delete the message the link came in.");
    // A ThreatFox card-skimming indicator steals payment details: the
    // advice is about the card, not downloads or phishing.
    const skimmer = createPendingSignalResults();
    feed({
      feed: "threatfox",
      detail: "lists this link as an indicator of card skimming",
      confidence: "high",
    })(skimmer);
    const skimming = buildThreatAssessment(skimmer).threatInfo;
    expect(skimming?.recommendations).toContain(
      "Don't enter payment details on this site.",
    );
    expect(skimming?.recommendations.join(" ")).not.toMatch(
      /download|phishing/i,
    );
    // SURBL's hacked-site list says nothing about downloads: a broken-into
    // site is as often a phishing page, so the advice stays general.
    const hacked = createPendingSignalResults();
    feed(
      {
        feed: "surbl",
        detail: "lists this domain as a site that was broken into",
        confidence: "high",
      },
      {
        feed: "spamhaus-dbl",
        detail: "lists this domain as a low-reputation domain",
      },
    )(hacked);
    const brokenInto = buildThreatAssessment(hacked);
    expect(brokenInto.verdict).toBe("malicious");
    expect(brokenInto.threatInfo?.recommendations[0]).toBe(
      "Don't enter passwords, payment details, or one-time codes on this site.",
    );
  });

  it("agrees every count with its noun", () => {
    const signals = createPendingSignalResults();
    vt({ malicious: 1, suspicious: 1 })(signals);
    feed()(signals);
    gsb("SOCIAL_ENGINEERING")(signals);
    signals.dns = failedSignal("DNS timed out.", 2_000);

    const copy = allCopy(signals);

    expect(copy).toContain(
      "1 VirusTotal engine marked this link as malicious.",
    );
    expect(copy).toContain(
      "1 VirusTotal engine marked this link as suspicious.",
    );
    expect(copy.join(" ")).toMatch(/DNS Profile.*didn't finish/);
    expect(copy.join(" ")).toMatch(/1 other major reputation source found/);
    // The D2 bug: "1 high-confidence sources".
    for (const line of copy) {
      expect(line).not.toMatch(
        /\b1 (?:[a-z-]+ ){0,3}(?:engines|sources|signals|checks|days|hops|matches|iframes|links|listings)\b/i,
      );
    }
  });
});

describe("confidence reasons and coverage", () => {
  it("states the Unknown cause once and never calls clean sources 'other'", async () => {
    const signals = await fixtureSignals("unreachable.scrutinix.test");
    const { verdict, threatInfo } = buildThreatAssessment(signals);
    const reasons = threatInfo?.confidenceReasons ?? [];

    expect(verdict).toBe("unknown");
    expect(threatInfo?.summary).toBe(
      "The site didn't respond, so we couldn't look at the page itself.",
    );
    for (const reason of reasons) {
      expect(reason).not.toMatch(/didn't respond/);
      expect(reason).not.toMatch(/\bother\b|lowers certainty|tempered/);
    }
    expect(reasons).toContain(
      "VirusTotal, Google Safe Browsing, and Threat Feeds found nothing, but they can't vouch for the page itself.",
    );
  });

  it("only says 'other' sources when a previous line named one", () => {
    const signals = createPendingSignalResults();
    vt({ harmless: 50 })(signals);
    feed({ feed: "spamhaus-dbl" })(signals);
    gsb()(signals);
    ml("risky", 0.7)(signals);

    const { verdict, threatInfo } = buildThreatAssessment(signals);
    expect(verdict).toBe("suspicious");
    const reasons = threatInfo?.confidenceReasons ?? [];
    expect(reasons.join(" ")).not.toMatch(/\bother\b/);
    expect(reasons).toContain(
      "2 major reputation sources found nothing, which lowers certainty.",
    );
  });

  it("words a partial Threat Feeds result the same as the coverage caveat", () => {
    const signals = createPendingSignalResults();
    vt({ harmless: 8 })(signals);
    feed()(signals);
    signals.threatFeeds.data!.warnings = ["SURBL is unavailable."];
    const { verdict, threatInfo } = buildThreatAssessment(signals);
    const caveat = getCoverageCaveat({ verdict, signals });

    expect(caveat).toMatch(/Threat Feeds only partly finished/);
    expect(threatInfo?.confidenceReasons.join(" ")).toMatch(
      /Threat Feeds only partly finished, which capped confidence\./,
    );
  });

  it("says nothing about coverage when every check finished in full", async () => {
    const { threatInfo } = buildThreatAssessment(
      await fixtureSignals("example.com"),
    );
    for (const reason of threatInfo?.confidenceReasons ?? []) {
      expect(reason).not.toMatch(
        /of 8 checks finished|returned full results|didn't finish|full answer/,
      );
    }
    expect(threatInfo?.confidenceReasons).toContain(
      "3 major reputation sources found nothing.",
    );
    expect(threatInfo?.limitations).toEqual([]);
  });

  it("names the checks that fell short, with agreement", async () => {
    const signals = await fixtureSignals("example.com");
    signals.dns = failedSignal("timeout");
    let reasons = buildThreatAssessment(signals).threatInfo?.confidenceReasons;
    expect(reasons).toContain(
      "DNS Profile didn't finish, which lowers confidence.",
    );

    signals.virusTotal = failedSignal("timeout");
    reasons = buildThreatAssessment(signals).threatInfo?.confidenceReasons;
    expect(reasons).toContain(
      "VirusTotal and DNS Profile didn't finish, which capped confidence.",
    );

    // Only Safe and Unknown have a cap; a risky result just loses points.
    const listed = structuredClone(signals);
    gsb("MALWARE")(listed);
    listed.threatFeeds.data!.warnings = ["URLhaus lookup failed."];
    const risky = buildThreatAssessment(listed);
    expect(risky.verdict).toBe("malicious");
    expect(risky.threatInfo?.confidenceReasons).toEqual(
      expect.arrayContaining([
        "VirusTotal and DNS Profile didn't finish, which lowers confidence.",
        "Threat Feeds only partly finished, which lowers confidence.",
      ]),
    );

    signals.virusTotal = (await fixtureSignals("example.com")).virusTotal;
    signals.mlEnsemble.data!.warnings = ["The local model was unavailable."];
    reasons = buildThreatAssessment(signals).threatInfo?.confidenceReasons;
    expect(reasons).toContain("Link Pattern Model didn't give a full answer.");
  });
});

describe("a link to a bare IP address", () => {
  it("isn't told its DNS check was partial: zone records don't apply", async () => {
    const signals = await fixtureSignals("example.com");
    const before = buildThreatAssessment(signals).threatInfo;
    Object.assign(signals.dns.data!, {
      subjectType: "ip",
      addresses: ["1.1.1.1"],
      observations: ["DNS zone records do not apply to literal IP targets."],
    });
    expect(getSignalSeverity("success", signals.dns.data, "dns")).toBe("clear");
    expect(
      buildThreatAssessment(signals).threatInfo?.confidenceReasons,
    ).toEqual(before?.confidenceReasons);
  });
});

describe("Safe recommendations", () => {
  async function safeResult(edit: (signals: SignalResults) => void) {
    const signals = await fixtureSignals("example.com");
    edit(signals);
    const assessment = buildThreatAssessment(signals);
    return { ...assessment, url: "https://example.com/", signals };
  }

  it("does not repeat a provisional imperative as the first thing to do", async () => {
    const limited = await safeResult((signals) => {
      signals.virusTotal = failedSignal("timeout");
    });
    const moderate = await safeResult((signals) => {
      signals.googleSafeBrowsing = skippedSignal("No API key.");
      signals.threatFeeds = skippedSignal("No feeds.");
    });

    // Confident and unscored, but the browser goes on to an address nobody
    // opened, or the TLS probe broke.
    const refreshed = await safeResult((signals) => {
      signals.redirectChain.data!.content!.metaRefreshTarget =
        "https://example.com/home";
    });
    const handedOff = await safeResult((signals) => {
      signals.redirectChain.data!.hops = [
        {
          url: "https://example.com/",
          status: 302,
          location: "mailto:a@example.com",
        },
      ];
    });
    for (const result of [refreshed, handedOff]) {
      expect(result.threatInfo).toMatchObject({
        confidenceLabel: "high",
        hasPositiveEvidence: false,
      });
    }
    const brokenProbe = {
      ...(await safeResult((signals) => {
        noCertificate({ probeFailed: true })(signals);
      })),
      metadata: { partialFailure: true },
    };

    for (const result of [
      limited,
      moderate,
      refreshed,
      handedOff,
      brokenProbe,
    ]) {
      expect(result.verdict).toBe("safe");
      expect(getVerdictGuidance(result).imperative).toMatch(/who sent/i);
      for (const item of result.threatInfo?.recommendations ?? []) {
        expect(item).not.toMatch(/who sent/i);
      }
    }
    expect(moderate.threatInfo?.confidenceLabel).not.toBe("high");
  });

  it("keeps the sender check for a confident, fully covered Safe", async () => {
    const result = await safeResult(() => {});
    expect(result.threatInfo?.confidenceLabel).toBe("high");
    expect(getVerdictGuidance(result).imperative).toBe("Looks safe to open.");
    expect(result.threatInfo?.recommendations).toEqual([
      "Still check who sent the link before you sign in or pay.",
      "Be extra careful with shortened or urgent-sounding links.",
    ]);
    const minor = await safeResult(vt({ malicious: 1 }));
    expect(minor.threatInfo?.recommendations).toEqual([
      "Be extra careful with shortened or urgent-sounding links.",
    ]);
  });
});

describe("limited coverage: summary and caveat agree", () => {
  // Notes are empty wherever a check can have none: the claim and the caveat
  // come from what the check found, never from its wording.
  it.each<[string, (signals: SignalResults) => void, string | null]>([
    ["nothing when every check ran in full", () => {}, null],
    [
      "a certificate it couldn't fully verify",
      ssl({ validationState: "warning" }),
      "TLS Certificate couldn't be fully verified.",
    ],
    [
      "a certificate it couldn't read",
      noCertificate(),
      "TLS Certificate couldn't be checked.",
    ],
    [
      // TLS still answered, so the host isn't Unknown.
      "a site that never answered",
      redirect({ reachable: false, terminalStatus: null }),
      "Redirect Chain couldn't reach the site.",
    ],
    [
      "a registration record it couldn't get",
      whois(4_000, { available: false }),
      "Domain Registration couldn't be looked up.",
    ],
    [
      "a stale VirusTotal analysis",
      (signals) => {
        signals.virusTotal.data!.lastAnalysisDate = new Date(
          Date.now() - 90 * 24 * 60 * 60 * 1000,
        ).toISOString();
      },
      "VirusTotal's analysis is 90 days old.",
    ],
    [
      "a check that errored",
      (signals) => {
        signals.dns = failedSignal("DNS lookup timed out.");
      },
      "DNS Profile didn't finish.",
    ],
    [
      "a skipped check",
      (signals) => {
        signals.googleSafeBrowsing = skippedSignal("Not configured.");
      },
      "Google Safe Browsing doesn't apply to this link.",
    ],
    [
      "every limited check at once, in one sentence",
      (signals) => {
        ssl({ validationState: "warning" })(signals);
        whois(4_000, { available: false })(signals);
        signals.dns = failedSignal("x");
      },
      "DNS Profile didn't finish; TLS Certificate couldn't be fully verified; Domain Registration couldn't be looked up.",
    ],
  ])("names %s", async (_what, edit, caveat) => {
    const signals = await fixtureSignals("example.com");
    edit(signals);
    const { verdict, threatInfo } = buildThreatAssessment(signals);
    expect(verdict).toBe("safe");
    expect(threatInfo?.hasPositiveEvidence).toBe(false);
    expect(getCoverageCaveat({ verdict, signals })).toBe(caveat);
    expect(threatInfo?.summary.includes("some checks were limited")).toBe(
      caveat !== null,
    );
  });

  it.each([{}, { probeFailed: true }])(
    "never calls a certificate it couldn't read partial (%j)",
    async (data) => {
      const signals = await fixtureSignals("example.com");
      noCertificate({ ...data, observations: ["No handshake."] })(signals);
      const { threatInfo } = buildThreatAssessment(signals);
      expect(threatInfo?.limitations).toEqual([
        "TLS Certificate: No handshake.",
      ]);
      expect(threatInfo?.confidenceReasons).toContain(
        "TLS Certificate didn't give a full answer.",
      );
    },
  );

  it("lets Unknown's summary alone say the site didn't respond", async () => {
    const signals = await fixtureSignals("unreachable.scrutinix.test");
    const { verdict } = buildThreatAssessment(signals);
    expect(verdict).toBe("unknown");
    expect(getCoverageCaveat({ verdict, signals }) ?? "").not.toMatch(
      /couldn't reach the site|TLS Certificate/,
    );
  });
});

/** A result as history stored it before `scoredSignals` existed. */
function legacyHistoryEntry(signals: SignalResults) {
  const { verdict, threatInfo } = buildThreatAssessment(signals);
  const legacyThreatInfo: Record<string, unknown> = { ...threatInfo };
  delete legacyThreatInfo.scoredSignals;
  const entry = sanitizeHistoryEntry({
    id: "legacy",
    url: "https://short.example/a",
    verdict,
    signals,
    threatInfo: legacyThreatInfo,
    metadata: {
      scanId: "legacy",
      startedAt: "2026-09-01T00:00:00.000Z",
      completedAt: "2026-09-01T00:00:01.000Z",
      cacheHit: false,
      partialFailure: false,
      signalCount: 8,
      durationMs: 1_000,
    },
    savedAt: "2026-09-01T00:00:01.000Z",
  });
  if (!entry) throw new Error("legacy entry failed to sanitize");
  return entry;
}

describe("withScoredSignals (history saved before scoredSignals)", () => {
  it("re-derives the scored checks so the strip and rows show the evidence", () => {
    const signals = cleanSignals();
    withLureRedirect(signals, { hiddenIframe: true });
    withDomainAge(signals, 100);
    const legacy = legacyHistoryEntry(signals);
    expect(legacy.threatInfo?.scoredSignals).toBeUndefined();

    const entry = withScoredSignals(legacy);

    // Signal order, exactly as a fresh scan stores it.
    expect(entry.threatInfo?.scoredSignals).toEqual(
      buildThreatAssessment(signals).threatInfo?.scoredSignals,
    );
    expect(entry.threatInfo?.scoredSignals).toEqual(["whois", "redirectChain"]);
    // Stored verdict, score, and copy stay exactly as saved.
    expect(entry.verdict).toBe(legacy.verdict);
    expect(entry.threatInfo?.score).toBe(legacy.threatInfo?.score);
    expect(entry.threatInfo?.summary).toBe(legacy.threatInfo?.summary);
  });

  it("judges the entry as of its own check time, not when it is reopened", () => {
    // Checked 2026-09-01: a 2-day-old certificate on a 10-day-old domain
    // (the fresh-setup rule). Reopened weeks later, the certificate would
    // be weeks old and the rule would no longer hold.
    const signals = cleanSignals();
    withDomainAge(signals, 10);
    if (signals.ssl.data) {
      signals.ssl.data.validFrom = "2026-08-30T00:00:00.000Z";
    }
    const entry = withScoredSignals(legacyHistoryEntry(signals));

    expect(entry.threatInfo?.scoredSignals).toContain("ssl");
    expect(
      getScoredSignals(signals, Date.parse("2026-09-01T00:00:01.000Z")).has(
        "ssl",
      ),
    ).toBe(true);
    expect(
      getScoredSignals(signals, Date.parse("2026-10-01T00:00:00.000Z")).has(
        "ssl",
      ),
    ).toBe(false);
  });

  it("never pairs another site's certificate with the link's domain age", () => {
    // A 10-day-old short-link domain that moves to an established site
    // whose certificate renewed 2 days ago: not the fresh-setup pattern.
    const checkedAt = Date.parse("2026-09-01T00:00:00.000Z");
    const signals = cleanSignals();
    withDomainAge(signals, 10);
    if (signals.ssl.data) {
      signals.ssl.data.validFrom = "2026-08-30T00:00:00.000Z";
    }
    expect(getScoredSignals(signals, checkedAt).has("ssl")).toBe(true);

    if (signals.ssl.data) signals.ssl.data.otherSite = "landing.example";
    expect(getScoredSignals(signals, checkedAt).has("ssl")).toBe(false);
    const https = getSummaryQuestions({
      url: "http://short.example/x",
      signals,
      now: checkedAt,
    }).find((question) => question.id === "https");
    expect(https?.why).not.toMatch(/brand-new certificate/);
  });

  it("keeps an explicit empty list and results without threat info", () => {
    const safe = cleanSignals();
    const { verdict, threatInfo } = buildThreatAssessment(safe);
    expect(threatInfo?.scoredSignals).toEqual([]);
    const stored = { ...legacyHistoryEntry(safe), verdict, threatInfo };
    // Even if the engine would now score something, a stored [] stands.
    withDomainAge(stored.signals, 100);
    expect(withScoredSignals(stored)).toBe(stored);

    const failed = { ...stored, threatInfo: null };
    expect(withScoredSignals(failed)).toBe(failed);
  });
});

describe("redirectsOverHttp", () => {
  it.each([
    ["http://site.com/a", 301, "http://site.com/b", true],
    // A relative location stays on the hop's own scheme.
    ["http://site.com/a", 301, "/b", true],
    ["https://site.com/a", 301, "/b", false],
    // A hop saved without its own address still reads an absolute location.
    ["", 301, "http://site.com/b", true],
    ["", 301, "/b", false],
    // A response that doesn't redirect isn't one, whatever its Location.
    ["http://site.com/a", 200, "/b", false],
    ["https://site.com/a", 200, "http://site.com/b", false],
    ...[302, 303, 307, 308].map(
      (status) => ["http://site.com/a", status, "/b", true] as const,
    ),
  ] as const)("%s %i to %s: %s", (url, status, location, expected) => {
    expect(redirectsOverHttp({ url, status, location })).toBe(expected);
  });
});
