import { describe, expect, it } from "vitest";

import {
  CONFIDENCE,
  CONVICTS_AT,
  DISCOUNTS_OFF_AT,
  LINK_CHECK_MAX,
  PATTERN_MODEL_EVALUATION,
  RULES,
  SCORING_TABLES,
} from "@/lib/domain/methodology";
import {
  THREATFOX_HIGH_CONFIDENCE,
  VT_CONVICTION_ENGINES,
  VT_STALE_ANALYSIS_DAYS,
} from "@/lib/domain/reputation";
import { scoreBand } from "@/lib/domain/score-bands";
import { createPendingSignalResults } from "@/lib/domain/types";
import {
  buildThreatAssessment,
  CONFIDENCE_POLICY,
  collectContributions,
  getScoredSignals,
  scoreToConfidenceLabel,
} from "@/lib/domain/verdict";
import { MANY_ADDRESS_RECORDS } from "@/lib/server/signals/dns";
import { fixtureSignals } from "@/tests/fixtures/scenario-signals";
import {
  dns,
  feed,
  gsb,
  ml,
  page,
  redirect,
  ssl,
  vt,
  whois,
  type Edit,
} from "@/tests/fixtures/signal-edits";

/**
 * /about prints the scoring method from `lib/domain/methodology.ts`. Every
 * row runs through the real engine: `add` on top of `base` must move the
 * score by exactly `points`, including just past each threshold the row
 * names. Every number a row prints must be one it declares in `NUMBERS`,
 * so a changed weight, step, or threshold fails until page and engine
 * agree. The confidence section prints `CONFIDENCE_POLICY` itself.
 */

interface Scenario {
  add: Edit;
  base?: Edit;
  points: number;
  /** The row's text prints this number (false for in-between values). */
  stated?: false;
}

const DAY = 86_400_000;
const daysAgo = (days: number) =>
  new Date(Date.now() - days * DAY).toISOString();

const all =
  (...edits: Edit[]): Edit =>
  (signals) => {
    for (const edit of edits) edit(signals);
  };

function scoreOf(...edits: Edit[]) {
  const signals = createPendingSignalResults();
  all(...edits)(signals);
  // No finished check means no score at all: count it as nothing added.
  return buildThreatAssessment(signals).threatInfo?.score ?? 0;
}

const invalidCert = ssl({ validationState: "invalid" });
const harmlessVt = vt({ harmless: 60, lastAnalysisDate: daysAgo(30) });

const SCENARIOS: Record<string, Scenario[]> = {
  gsb: [
    { add: gsb("MALWARE"), points: 62 },
    // "plus 6 for each further kind": 62 + 6.
    { add: gsb("MALWARE", "SOCIAL_ENGINEERING"), points: 68, stated: false },
    {
      add: gsb("MALWARE", "SOCIAL_ENGINEERING", "UNWANTED_SOFTWARE"),
      points: 74,
    },
    {
      add: gsb(
        "MALWARE",
        "SOCIAL_ENGINEERING",
        "UNWANTED_SOFTWARE",
        "POTENTIALLY_HARMFUL_APPLICATION",
      ),
      points: 74,
    },
  ],
  "feed-url": [
    {
      add: feed({ feed: "urlhaus", confidence: "high", matchType: "url" }),
      points: 55,
    },
    {
      add: feed({ feed: "openphish", confidence: "high", matchType: "url" }),
      points: 55,
    },
  ],
  "feed-host": [
    { add: feed({ feed: "urlhaus", matchType: "host" }), points: 25 },
    { add: feed({ feed: "openphish", matchType: "host" }), points: 25 },
  ],
  "threatfox-high": [
    { add: feed({ feed: "threatfox", confidence: "high" }), points: 55 },
  ],
  "threatfox-medium": [
    { add: feed({ feed: "threatfox", confidence: "medium" }), points: 40 },
    { add: feed({ feed: "threatfox", matchType: "host" }), points: 40 },
  ],
  "threatfox-elsewhere": [
    {
      add: feed({
        feed: "threatfox",
        confidence: "high",
        listedElsewhereOnHost: true,
      }),
      points: 25,
    },
  ],
  // Spamhaus and SURBL wording is `lib/server/providers/dnsbl.ts`'s.
  "dbl-high": [
    {
      add: feed({
        feed: "spamhaus-dbl",
        confidence: "high",
        detail: "lists this domain as a phishing domain",
      }),
      points: 45,
    },
  ],
  "dbl-spam": [
    {
      add: feed({
        feed: "spamhaus-dbl",
        detail: "lists this domain as a low-reputation domain",
      }),
      points: 25,
    },
  ],
  "dbl-abused": [
    {
      add: feed({
        feed: "spamhaus-dbl",
        detail: "lists this domain as a legitimate domain that has been abused",
      }),
      points: 15,
    },
  ],
  "surbl-high": [
    {
      add: feed({
        feed: "surbl",
        confidence: "high",
        detail: "lists this domain for phishing",
      }),
      points: 35,
    },
  ],
  "surbl-abused": [
    {
      add: feed({ feed: "surbl", detail: "lists this domain as abused" }),
      points: 20,
    },
  ],
  "vt-malicious-few": [
    { add: vt({ malicious: 1 }), points: 12 },
    { add: vt({ malicious: 2 }), points: 22 },
    { add: vt({ malicious: 3 }), points: 32 },
    { add: vt({ malicious: 4 }), points: 42 },
  ],
  "vt-malicious-many": [
    { add: vt({ malicious: 5 }), points: 55 },
    // "plus 5 for each further engine": 55 + 5.
    { add: vt({ malicious: 6 }), points: 60, stated: false },
    { add: vt({ malicious: 11 }), points: 85 },
    { add: vt({ malicious: 40 }), points: 85 },
  ],
  "vt-suspicious": [
    { add: vt({ suspicious: 1 }), points: 4 },
    { add: vt({ suspicious: 3 }), points: 12, stated: false },
    { add: vt({ suspicious: 4 }), points: 16 },
    { add: vt({ suspicious: 9 }), points: 16 },
  ],

  "ml-malicious": [
    { add: ml("malicious", 1), points: 45 },
    // 45 × 0.9 = 40.5, rounded to 41; 45 × 0.55 = 24.75, rounded to 25.
    { add: ml("malicious", 0.9), points: 41, stated: false },
    { add: ml("malicious", 0.55), points: 25 },
    // 45 × 0.1 = 4.5, rounded to 5, but at least 25.
    { add: ml("malicious", 0.1), points: 25 },
  ],
  "ml-risky": [
    { add: ml("risky", 1), points: 16 },
    { add: ml("risky", 0.5), points: 8, stated: false },
    { add: ml("risky", 0.03), points: 0 },
  ],
  "cert-invalid": [{ add: invalidCert, points: 28 }],
  "cert-untrusted": [
    {
      add: ssl({ validationState: "untrusted", selfSigned: true }),
      points: 26,
    },
  ],
  "cert-fresh": [
    { base: whois(10), add: ssl({ validFrom: daysAgo(2) }), points: 12 },
    { base: whois(29), add: ssl({ validFrom: daysAgo(6.5) }), points: 12 },
    {
      base: whois(10),
      add: ssl({ validFrom: daysAgo(7) }),
      points: 0,
    },
    {
      base: whois(30),
      add: ssl({ validFrom: daysAgo(2) }),
      points: 0,
    },
  ],
  "age-month": [
    { add: whois(0), points: 15 },
    { add: whois(29), points: 15 },
  ],
  "age-young": [
    { add: whois(30), points: 8 },
    { add: whois(179), points: 8 },
    { add: whois(180), points: 0 },
  ],
  "dns-punycode": [
    { add: dns("The hostname uses punycode encoding."), points: 8 },
  ],
  "dns-addresses": [
    {
      add: dns(
        "The hostname resolves to an unusually high number of address records.",
      ),
      points: 4,
    },
  ],
  "redirect-hops": [
    { add: redirect({ totalHops: 3 }), points: 8 },
    { add: redirect({ totalHops: 2 }), points: 0 },
  ],
  "redirect-http": [
    {
      add: redirect({
        totalHops: 1,
        finalUrl: "http://site.com/",
        hops: [
          {
            url: "https://site.com/",
            status: 301,
            location: "http://site.com/",
          },
        ],
      }),
      points: 10,
    },
  ],
  "redirect-cross": [
    {
      add: redirect({
        totalHops: 1,
        finalUrl: "https://landing-page.com/",
        hops: [
          {
            url: "https://short-link.com/x",
            status: 301,
            location: "https://landing-page.com/",
          },
        ],
      }),
      points: 14,
    },
  ],
  "page-password": [
    {
      add: page({
        passwordInputCount: 1,
        crossOriginPasswordFormHosts: ["collect.com"],
      }),
      points: 20,
    },
    {
      // Another form leaves the site; the one asking for a password doesn't.
      add: page({
        passwordInputCount: 1,
        crossOriginFormHosts: ["newsletter.other"],
        crossOriginPasswordFormHosts: [],
      }),
      points: 0,
    },
  ],
  "page-obfuscation": [
    { add: page({ obfuscationHints: ["eval", "atob"] }), points: 10 },
    { add: page({ obfuscationHints: ["eval"] }), points: 0 },
  ],
  "page-iframes": [
    { add: page({ hiddenIframeCount: 1, iframeCount: 1 }), points: 8 },
    { add: page({ iframeCount: 3 }), points: 8 },
    { add: page({ iframeCount: 2 }), points: 0 },
  ],
  "page-refresh": [
    {
      add: page({ metaRefreshTarget: "https://elsewhere.com/" }),
      points: 8,
    },
  ],

  "vt-harmless": [
    { base: invalidCert, add: harmlessVt, points: -10 },
    {
      base: invalidCert,
      add: vt({ harmless: 60, lastAnalysisDate: daysAgo(30.9) }),
      points: -10,
    },
    // "(or has no date)": a missing or unreadable date doesn't count as old.
    { base: invalidCert, add: vt({ harmless: 60 }), points: -10 },
    {
      base: invalidCert,
      add: vt({ harmless: 60, lastAnalysisDate: "not a date" }),
      points: -10,
    },
    {
      base: invalidCert,
      add: vt({ harmless: 59, lastAnalysisDate: daysAgo(1) }),
      points: 0,
    },
    {
      base: invalidCert,
      add: vt({ harmless: 60, lastAnalysisDate: daysAgo(31) }),
      points: 0,
    },
    {
      base: invalidCert,
      add: vt({ harmless: 80, suspicious: 1, lastAnalysisDate: daysAgo(1) }),
      // The suspicious engine adds 4; no discount.
      points: 4,
      stated: false,
    },
  ],
  "domain-history": [
    { base: invalidCert, add: whois(365 * 5), points: -8 },
    { base: invalidCert, add: whois(365 * 5 - 1), points: 0 },
    {
      base: invalidCert,
      add: whois(365 * 5, { subdomainOf: "example.com" }),
      points: 0,
    },
    {
      base: invalidCert,
      add: whois(365 * 5, { sharedPlatform: true }),
      points: 0,
    },
  ],
};

/**
 * Every number each row prints, in the order it prints them (finding, then
 * points), so a changed figure or two thresholds swapped fail here; a
 * changed figure in the engine fails its scenario above. Thresholds are
 * written as digits for this reason.
 */
const NUMBERS: Record<string, number[]> = {
  gsb: [62, 6, 74],
  "feed-url": [55],
  "feed-host": [25],
  "threatfox-high": [THREATFOX_HIGH_CONFIDENCE, 55],
  "threatfox-medium": [40],
  "threatfox-elsewhere": [25],
  "dbl-high": [45],
  "dbl-spam": [25],
  "dbl-abused": [15],
  "surbl-high": [35],
  "surbl-abused": [20],
  "vt-malicious-few": [1, VT_CONVICTION_ENGINES - 1, 12, 22, 32, 42],
  "vt-malicious-many": [VT_CONVICTION_ENGINES, 55, 5, 85],
  "vt-suspicious": [4, 16],
  "ml-malicious": [45, 0, 1, 25],
  "ml-risky": [16],
  "cert-invalid": [28],
  "cert-untrusted": [26],
  "cert-fresh": [7, 30, 12],
  "age-month": [30, 15],
  "age-young": [30, 179, 8],
  "dns-punycode": [8],
  // The threshold, "IPv4 or IPv6" (per family, not a threshold), then points.
  "dns-addresses": [MANY_ADDRESS_RECORDS, 4, 6, 4],
  "redirect-hops": [3, 8],
  "redirect-http": [10],
  "redirect-cross": [14],
  "page-password": [20],
  "page-obfuscation": [2, 10],
  "page-iframes": [3, 8],
  "page-refresh": [8],
  "vt-harmless": [60, 30, 10],
  "domain-history": [5, 8],
};

const rows = SCORING_TABLES.flatMap((table) =>
  table.rows.map((row) => ({ ...row, table: table.id })),
);

function printedNumbers(text: string): number[] {
  return (text.match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
}

describe("/about scoring tables", () => {
  it("has engine scenarios and declared numbers for exactly the rows it prints", () => {
    const ids = rows.map((row) => row.id).sort();
    expect(Object.keys(SCENARIOS).sort()).toEqual(ids);
    expect(Object.keys(NUMBERS).sort()).toEqual(ids);
  });

  it.each(rows)(
    "$id prints exactly the numbers it declares, in order",
    (row) => {
      expect(printedNumbers(`${row.finding} ${row.points}`)).toEqual(
        NUMBERS[row.id],
      );
    },
  );

  it.each(rows)("$id: the engine adds what the page says", (row) => {
    for (const scenario of SCENARIOS[row.id] ?? []) {
      const base = scenario.base ?? (() => {});
      expect(scoreOf(base, scenario.add) - scoreOf(base)).toBe(scenario.points);
      if (scenario.points !== 0 && scenario.stated !== false) {
        expect(NUMBERS[row.id]).toContain(Math.abs(scenario.points));
        expect(row.points.startsWith("−")).toBe(scenario.points < 0);
      }
    }
  });

  it("files each finding under its check, weak exactly when the row says so", () => {
    for (const row of rows) {
      if (row.table === "discounts") {
        expect(row.check).toBeUndefined();
        continue;
      }
      for (const scenario of SCENARIOS[row.id] ?? []) {
        if (scenario.points <= 0) continue;
        const signals = createPendingSignalResults();
        scenario.base?.(signals);
        scenario.add(signals);
        expect(
          collectContributions(signals)
            .filter((finding) => finding.signal === row.check)
            .map((finding) => finding.quality === "low"),
          row.id,
        ).toEqual([Boolean(row.weak)]);
      }
    }
  });

  it("marks exactly the rows that convict on their own", () => {
    for (const row of rows) {
      const alone = (SCENARIOS[row.id] ?? []).map((scenario) =>
        scoreOf(scenario.add),
      );
      expect(alone.every((score) => score >= CONVICTS_AT)).toBe(
        Boolean(row.convicts),
      );
      if (!row.convicts) {
        expect(alone.every((score) => score < CONVICTS_AT)).toBe(true);
      }
    }
    expect(scoreBand(CONVICTS_AT).verdict).toBe("malicious");
    expect(scoreBand(CONVICTS_AT - 1).verdict).toBe("suspicious");
  });

  it("caps every finding about the link itself at the stated maximum", () => {
    const linkPoints = rows
      .filter((row) => row.table === "link")
      .flatMap((row) => SCENARIOS[row.id] ?? [])
      .map((scenario) => scenario.points);
    expect(Math.max(...linkPoints)).toBe(LINK_CHECK_MAX);
    expect(LINK_CHECK_MAX).toBeLessThan(CONVICTS_AT);

    // "even from one check": Redirects holds up to seven findings.
    const signals = createPendingSignalResults();
    redirect({
      totalHops: 3,
      finalUrl: "https://landing-page.com/",
      hops: [
        {
          url: "https://short-link.com/x",
          status: 301,
          location: "http://short-link.com/y",
        },
        { url: "https://landing-page.com/", status: 200 },
      ],
      content: {
        title: null,
        crossOriginFormHosts: ["collect.com"],
        crossOriginPasswordFormHosts: ["collect.com"],
        passwordInputCount: 1,
        iframeCount: 1,
        hiddenIframeCount: 1,
        obfuscationHints: [],
        metaRefreshTarget: null,
      },
    })(signals);
    expect([...getScoredSignals(signals)]).toEqual(["redirectChain"]);
    expect(buildThreatAssessment(signals).verdict).toBe("malicious");
    const link = SCORING_TABLES.find((table) => table.id === "link");
    expect(link?.notes[0]).toBe(
      `No single finding here can make a link Malicious: the most any one adds is ${LINK_CHECK_MAX}. Several together can, even from one check.`,
    );
  });

  it("states the shared-platform exception", () => {
    const lists = SCORING_TABLES.find((table) => table.id === "lists");
    expect(lists?.notes.join(" ")).toContain("github.com or docs.google.com");
  });

  it("prints the link pattern model's measured rates in order, and what it leaves out", () => {
    const link = SCORING_TABLES.find((table) => table.id === "link");
    const {
      sitesPer100,
      shortLinksPer100,
      accountLinksPer100,
      phishingPer100,
    } = PATTERN_MODEL_EVALUATION;
    expect(printedNumbers(link?.notes[1] ?? "")).toEqual(
      [
        sitesPer100,
        shortLinksPer100,
        accountLinksPer100,
        phishingPer100,
      ].flatMap((rate) => [rate, 100]),
    );
    expect(link?.notes[1]).toContain("not what follows a ? or #");
  });
});

describe("/about rules", () => {
  it("prints the engine's thresholds in the rules", () => {
    expect(RULES.map((rule) => printedNumbers(rule.text))).toEqual([
      [CONVICTS_AT, THREATFOX_HIGH_CONFIDENCE, VT_CONVICTION_ENGINES],
      [DISCOUNTS_OFF_AT],
      [],
      [],
    ]);
  });

  it("switches both discounts off at the stated single-finding size", () => {
    const listedAt45 = feed({
      feed: "spamhaus-dbl",
      confidence: "high",
      detail: "lists this domain as a phishing domain",
    });
    const modelAt45 = ml("malicious", 1);
    const modelAt44 = ml("malicious", 0.98);
    expect(scoreOf(listedAt45)).toBe(DISCOUNTS_OFF_AT);
    expect(scoreOf(modelAt45)).toBe(DISCOUNTS_OFF_AT);
    expect(scoreOf(modelAt44)).toBe(DISCOUNTS_OFF_AT - 1);

    expect(scoreOf(listedAt45, harmlessVt)).toBe(DISCOUNTS_OFF_AT);
    expect(scoreOf(modelAt45, whois(365 * 5))).toBe(DISCOUNTS_OFF_AT);
    expect(scoreOf(modelAt44, harmlessVt)).toBe(DISCOUNTS_OFF_AT - 1 - 10);
    expect(scoreOf(modelAt44, whois(365 * 5))).toBe(DISCOUNTS_OFF_AT - 1 - 8);
  });

  it("switches the domain-age discount off when any list flagged the link", () => {
    expect(scoreOf(invalidCert, vt({ suspicious: 1 }), whois(365 * 5))).toBe(
      28 + 4,
    );
  });
});

describe("/about confidence", () => {
  it("prints the engine's own cut-offs", () => {
    expect(CONFIDENCE.high).toBe("85");
    expect(CONFIDENCE.moderate).toBe("50");
    const { labels } = CONFIDENCE_POLICY;
    expect(scoreToConfidenceLabel(labels.high)).toBe("high");
    expect(scoreToConfidenceLabel(labels.high - 0.01)).toBe("moderate");
    expect(scoreToConfidenceLabel(labels.moderate)).toBe("moderate");
    expect(scoreToConfidenceLabel(labels.moderate - 0.01)).toBe("low");
  });

  it("caps a Safe result when a major list is missing or answers only in part", async () => {
    const clean = await fixtureSignals("example.com");
    const full = buildThreatAssessment(clean);
    expect(full.verdict).toBe("safe");
    expect(full.threatInfo?.confidenceLabel).toBe("high");

    // Unconfigured, not failed: the most a Safe result can have with a list
    // missing, so the cap is what binds.
    const skipped = {
      status: "skipped" as const,
      error: "Not configured.",
      durationMs: 0,
      data: null,
    };
    const one = buildThreatAssessment({ ...clean, virusTotal: skipped });
    expect(one.threatInfo?.confidence).toBe(
      CONFIDENCE_POLICY.caps.safeOneListMissing,
    );
    expect(one.threatInfo?.confidenceLabel).not.toBe("high");

    const feeds = clean.threatFeeds;
    if (feeds.status !== "success" || !feeds.data) throw new Error("fixture");
    const partial = buildThreatAssessment({
      ...clean,
      threatFeeds: {
        ...feeds,
        data: { ...feeds.data, warnings: ["One feed didn't answer."] },
      },
    });
    expect(partial.threatInfo?.confidence).toBe(
      CONFIDENCE_POLICY.caps.safeOneListMissing,
    );

    const two = buildThreatAssessment({
      ...clean,
      virusTotal: skipped,
      googleSafeBrowsing: skipped,
    });
    expect(two.threatInfo?.confidence).toBeLessThanOrEqual(
      CONFIDENCE_POLICY.caps.safeListsMissing,
    );
  });

  it("caps a Safe result on a stale VirusTotal analysis", async () => {
    const clean = await fixtureSignals("example.com");
    const vtSignal = clean.virusTotal;
    if (vtSignal.status !== "success" || !vtSignal.data) {
      throw new Error("fixture");
    }
    const stale = buildThreatAssessment({
      ...clean,
      virusTotal: {
        ...vtSignal,
        data: { ...vtSignal.data, lastAnalysisDate: daysAgo(31) },
      },
    });
    expect(stale.threatInfo?.confidence).toBe(
      CONFIDENCE_POLICY.caps.safeStaleVirusTotal,
    );
  });

  it("caps Unknown", async () => {
    const unknown = buildThreatAssessment(
      await fixtureSignals("unreachable.scrutinix.test"),
    );
    expect(unknown.verdict).toBe("unknown");
    expect(unknown.threatInfo?.confidence).toBeLessThanOrEqual(
      CONFIDENCE_POLICY.caps.unknown,
    );
    expect(unknown.threatInfo?.confidenceLabel).toBe("low");
  });

  it("prints each step's figure from its own policy field", () => {
    const policy = CONFIDENCE_POLICY;
    const pct = (share: number) => String(Math.round(share * 1000) / 10);
    const agreement = policy.modelAgreementShare;
    expect(CONFIDENCE.steps.map((row) => row.points)).toEqual([
      `${pct(policy.start)}%`,
      `+${pct(policy.perDataRichCheck)}`,
      `+${pct(policy.perThinCheck)}`,
      `+${pct(policy.perSkippedCheck)}`,
      `−${pct(policy.perFailedCheck)}`,
      `−${pct(policy.perLimitation)}, at most −${pct(policy.maxLimitations)} in all`,
      [agreement.agree, agreement.oneMember, agreement.disagree]
        .map((share) => `+${pct(policy.modelAgreement * share)}`)
        .join(" / "),
      `+${pct(policy.safe.perCleanList)}`,
      `−${pct(policy.safe.perMissingList)}`,
      `−${pct(policy.safe.noCleanList)}`,
      `+${pct(policy.risky.perFlaggingList)}`,
      `−${pct(policy.risky.perCleanList)}, at most −${pct(policy.risky.maxCleanLists)} in all`,
      `−${pct(policy.risky.perMissingList)}`,
      `+${pct(policy.risky.corroborated)}`,
    ]);
    expect(
      CONFIDENCE.steps.flatMap((row) => printedNumbers(row.finding)),
    ).toEqual([policy.risky.corroboratedKinds, 30, 179]);
  });

  it("prints each cap from its own policy field", () => {
    const policy = CONFIDENCE_POLICY;
    const pct = (share: number) => Math.round(share * 1000) / 10;
    expect(CONFIDENCE.caps.map(printedNumbers)).toEqual([
      [
        pct(policy.caps.safeOneListMissing),
        policy.caps.manyListsMissing,
        pct(policy.caps.safeListsMissing),
      ],
      [VT_STALE_ANALYSIS_DAYS, pct(policy.caps.safeStaleVirusTotal)],
      [pct(policy.caps.unknown)],
      [pct(policy.floor), pct(policy.safeCeiling), pct(policy.riskyCeiling)],
    ]);
    // The two exceptions a review found missing: keep them stated.
    expect(CONFIDENCE.footnote).toContain(
      "not even with a shared-platform listing set aside",
    );
    expect(
      CONFIDENCE.steps.find((row) =>
        row.finding.startsWith("Each check that finished without much"),
      )?.finding,
    ).toContain("answered only in part and found nothing");
  });

  it("gives no clean-feed credit for a set-aside shared-platform listing, and full credit to a partial answer with a hit", async () => {
    // A risky result, so neither Safe's caps nor its 97% ceiling hide the
    // difference.
    const clean = await fixtureSignals("example.com");
    gsb("MALWARE")(clean);
    const feeds = clean.threatFeeds;
    if (feeds.status !== "success" || !feeds.data) throw new Error("fixture");
    const confidenceWith = (data: typeof feeds.data) =>
      buildThreatAssessment({ ...clean, threatFeeds: { ...feeds, data } })
        .threatInfo?.confidence ?? Number.NaN;
    const policy = CONFIDENCE_POLICY;

    // The footnote: with a listing set aside, the feeds didn't answer clean.
    expect(
      confidenceWith({ ...feeds.data, sharedPlatformListingsIgnored: true }) -
        confidenceWith(feeds.data),
    ).toBeCloseTo(policy.risky.perCleanList, 5);

    // The thin-check row: a partial answer is thin only when it found
    // nothing. With a hit it counts in full (and, being a second kind of
    // finding beside Google's, corroborates).
    const abused = {
      feed: "spamhaus-dbl" as const,
      matchedUrl: "example.com",
      detail: "lists this domain as a legitimate domain that has been abused",
      confidence: "medium" as const,
      matchType: "host" as const,
    };
    expect(
      confidenceWith({
        ...feeds.data,
        matches: [abused],
        warnings: ["Down."],
      }) - confidenceWith({ ...feeds.data, matches: [], warnings: ["Down."] }),
    ).toBeCloseTo(
      policy.perDataRichCheck - policy.perThinCheck + policy.risky.corroborated,
      5,
    );
  });
});
