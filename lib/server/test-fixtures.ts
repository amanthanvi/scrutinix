import type { SignalName, SignalPayloadMap } from "@/lib/domain/types";
import type { NormalizedUrl } from "@/lib/domain/url";

/**
 * Deterministic offline signal fixtures for end-to-end tests.
 *
 * When SCRUTINIX_TEST_FIXTURES=1 the analyze orchestrator swaps its real
 * provider table for one of these per-hostname scenarios, so the e2e suite
 * never touches the network and always sees the same verdicts:
 *
 *   malicious.scrutinix.test    -> VirusTotal conviction (malicious)
 *   unreachable.scrutinix.test  -> dead host (unknown)
 *   feed-hit.scrutinix.test     -> URLhaus exact listing (malicious)
 *   critical.scrutinix.test     -> VirusTotal + Safe Browsing + feed (critical)
 *   error.scrutinix.test        -> every check fails (error)
 *   long-hop.scrutinix.test     -> one redirect to a 63-letter hostname
 *   anything else               -> clean (safe)
 *
 * Hosting networks use documentation ASNs (RFC 5398): clean hosts sit on
 * AS64496 FIXTURE-HOSTING (US), the flagged scenarios on AS64500
 * EXAMPLE-NET (NL).
 *
 * This module is inert in production: it only activates through the explicit
 * environment flag, and it exports pure data behind one function.
 */

export type SignalProviderTable = {
  [K in SignalName]: () => Promise<SignalPayloadMap[K]>;
};

export function getFixtureSignalProviders(
  target: NormalizedUrl,
): SignalProviderTable | null {
  if (process.env.SCRUTINIX_TEST_FIXTURES !== "1") {
    return null;
  }

  if (target.hostname === "error.scrutinix.test") {
    const fail = async (): Promise<never> => {
      throw new Error("Fixture provider failure.");
    };
    return {
      virusTotal: fail,
      mlEnsemble: fail,
      googleSafeBrowsing: fail,
      threatFeeds: fail,
      ssl: fail,
      whois: fail,
      dns: fail,
      redirectChain: fail,
    };
  }

  const signals = buildFixtureSignals(target);
  return {
    virusTotal: async () => signals.virusTotal,
    mlEnsemble: async () => signals.mlEnsemble,
    googleSafeBrowsing: async () => signals.googleSafeBrowsing,
    threatFeeds: async () => signals.threatFeeds,
    ssl: async () => signals.ssl,
    whois: async () => signals.whois,
    dns: async () => signals.dns,
    redirectChain: async () => signals.redirectChain,
  };
}

const FLAGGED_HOSTING = {
  ip: "203.0.113.66",
  asn: 64500,
  asName: "EXAMPLE-NET",
  prefix: "203.0.113.0/24",
  registeredCountry: "NL",
} as const;

const HOUR_MS = 1000 * 60 * 60;
/** Ahead of now, so the certificate and registration never read as expired. */
const FIXTURE_DAYS_REMAINING = 200;

/** The longest DNS label (63 letters, no break points): a phone-layout probe. */
const LONGEST_LABEL_HOST =
  "accountverificationandsecuritycheckpointforyoursigninportalnowx.com";

function buildFixtureSignals(target: NormalizedUrl): SignalPayloadMap {
  const clean = buildCleanSignals(target);
  const flaggedDns = {
    ...clean.dns,
    addresses: [FLAGGED_HOSTING.ip],
    hosting: FLAGGED_HOSTING,
  };
  // Relative to now so the "Listed … ago" row reads the same on every run.
  const listedAt = new Date(Date.now() - 6 * HOUR_MS).toISOString();

  switch (target.hostname) {
    case "malicious.scrutinix.test":
      return {
        ...clean,
        virusTotal: {
          ...clean.virusTotal,
          malicious: 7,
          suspicious: 2,
          harmless: 40,
          undetected: 21,
          results: [
            { engine: "FixtureAV", category: "malicious", result: "phishing" },
            {
              engine: "FixtureGuard",
              category: "malicious",
              result: "malware",
            },
          ],
        },
        dns: flaggedDns,
      };
    case "unreachable.scrutinix.test":
      return {
        ...clean,
        ssl: {
          ...clean.ssl,
          protocol: null,
          available: false,
          validationState: "unavailable",
          authorized: false,
          issuer: null,
          subject: null,
          validFrom: null,
          validTo: null,
          daysRemaining: null,
          fingerprint256: null,
          observations: ["No TLS handshake could be completed."],
        },
        dns: {
          ...clean.dns,
          addresses: [],
          nameservers: [],
          mx: [],
          txt: [],
          observations: ["No addresses resolved for this hostname."],
          hosting: undefined,
        },
        redirectChain: {
          ...clean.redirectChain,
          finalUrl: target.normalizedUrl,
          reachable: false,
          terminalStatus: null,
          terminalError: "The host did not respond.",
          hops: [],
          content: null,
        },
      };
    case "critical.scrutinix.test":
      return {
        ...clean,
        virusTotal: {
          ...clean.virusTotal,
          malicious: 24,
          suspicious: 4,
          harmless: 30,
          undetected: 12,
          results: [
            { engine: "FixtureAV", category: "malicious", result: "phishing" },
            {
              engine: "FixtureGuard",
              category: "malicious",
              result: "malware",
            },
          ],
        },
        googleSafeBrowsing: {
          ...clean.googleSafeBrowsing,
          matches: [
            {
              threatType: "SOCIAL_ENGINEERING",
              platformType: "ANY_PLATFORM",
              threatEntryType: "URL",
            },
            {
              threatType: "MALWARE",
              platformType: "ANY_PLATFORM",
              threatEntryType: "URL",
            },
          ],
        },
        threatFeeds: {
          ...clean.threatFeeds,
          matches: [
            {
              feed: "urlhaus",
              matchedUrl: target.normalizedUrl,
              detail: "lists this link as active malware distribution",
              confidence: "high",
              matchType: "url",
              listedAt,
            },
          ],
        },
        dns: flaggedDns,
      };
    case "feed-hit.scrutinix.test":
      return {
        ...clean,
        threatFeeds: {
          ...clean.threatFeeds,
          matches: [
            {
              feed: "urlhaus",
              matchedUrl: target.normalizedUrl,
              detail: "lists this link as active malware distribution",
              confidence: "high",
              matchType: "url",
              listedAt,
            },
          ],
        },
        dns: flaggedDns,
      };
    case "long-hop.scrutinix.test": {
      const finalUrl = `https://${LONGEST_LABEL_HOST}/`;
      return {
        ...clean,
        redirectChain: {
          ...clean.redirectChain,
          finalUrl,
          totalHops: 1,
          hops: [
            { url: target.normalizedUrl, status: 302, location: finalUrl },
            { url: finalUrl, status: 200 },
          ],
        },
      };
    }
    default:
      return clean;
  }
}

function buildCleanSignals(target: NormalizedUrl): SignalPayloadMap {
  const checkedAt = new Date().toISOString();
  const expiresAt = new Date(
    Date.now() + (FIXTURE_DAYS_REMAINING * 24 + 1) * HOUR_MS,
  ).toISOString();

  return {
    virusTotal: {
      malicious: 0,
      suspicious: 0,
      harmless: 70,
      undetected: 20,
      timeout: 0,
      results: [],
      permalink: `https://www.virustotal.com/gui/url/fixture-${target.hostname}`,
      lastAnalysisDate: checkedAt,
    },
    mlEnsemble: {
      transformerModel: {
        label: "benign",
        score: 0.04,
        reasons: ["Fixture classifier saw no phishing patterns."],
        model: "fixture-transformer",
      },
      lexicalModel: {
        label: "benign",
        score: 0.05,
        reasons: ["Nothing unusual in the link's wording or structure."],
        model: "lexical-heuristic",
      },
      consensusLabel: "benign",
      consensusScore: 0.05,
      reasons: ["Nothing unusual in the link's wording or structure."],
      warnings: [],
    },
    googleSafeBrowsing: {
      checkedAt,
      matches: [],
    },
    threatFeeds: {
      checkedAt,
      matches: [],
      observations: [],
      warnings: [],
    },
    ssl: {
      protocol: "TLSv1.3",
      available: true,
      validationState: "trusted",
      authorized: true,
      authorizationError: null,
      issuer: "Fixture CA",
      subject: target.hostname,
      validFrom: "2026-01-01T00:00:00.000Z",
      validTo: expiresAt,
      daysRemaining: FIXTURE_DAYS_REMAINING,
      selfSigned: false,
      fingerprint256:
        "5E:2A:9C:41:0B:7D:E3:88:12:F4:6A:C0:39:D5:7E:21:AB:04:CF:93:60:1E:B8:4D:72:E9:0A:35:C6:5B:F1:8D",
      observations: [],
    },
    whois: {
      subjectType: "domain",
      available: true,
      registrar: "Fixture Registrar",
      registeredAt: "2018-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      expiresAt,
      ageDays: 3_100,
      country: "US",
      handle: "FIXTURE-DOMAIN",
      rdapUrl: `https://rdap.example.test/domain/${target.hostname}`,
      observations: [],
    },
    dns: {
      subjectType: "hostname",
      addresses: ["203.0.113.10"],
      cnames: [],
      mx: [`mx.${target.hostname}`],
      txt: ["v=spf1 -all", "google-site-verification=fixture-token"],
      nameservers: [`ns1.${target.hostname}`, `ns2.${target.hostname}`],
      reverseHostnames: [],
      anomalies: [],
      observations: [],
      hosting: {
        ip: "203.0.113.10",
        asn: 64496,
        asName: "FIXTURE-HOSTING",
        prefix: "203.0.113.0/24",
        registeredCountry: "US",
      },
    },
    redirectChain: {
      finalUrl: target.normalizedUrl,
      totalHops: 0,
      httpsUpgraded: false,
      reachable: true,
      terminalStatus: 200,
      terminalError: null,
      hops: [{ url: target.normalizedUrl, status: 200 }],
      observations: [],
      content: {
        title: `Fixture page for ${target.hostname}`,
        crossOriginFormHosts: [],
        passwordInputCount: 0,
        iframeCount: 0,
        hiddenIframeCount: 0,
        obfuscationHints: [],
        metaRefreshTarget: null,
      },
    },
  };
}
