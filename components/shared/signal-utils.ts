import {
  capitalize,
  countOf,
  daysSince,
  formatAge,
  formatElapsed,
  formatList,
} from "@/lib/domain/copy";
import {
  describeElsewhereListings,
  describeFeedFinding,
  describeFeedMatch,
  describeSafeBrowsingThreat,
  describeSafeBrowsingThreats,
  feedDisplayNames,
  humanizeToken,
  isElsewhereOnHost,
} from "@/lib/domain/feed-copy";
import { pageForward, REDIRECT_STATUSES } from "@/lib/domain/signal-severity";
import type {
  DNSData,
  GoogleSafeBrowsingData,
  HostingNetwork,
  MLSignalData,
  RedirectData,
  SignalName,
  SignalPayloadMap,
  SignalResult,
  SSLData,
  ThreatFeedsData,
  VirusTotalData,
  WhoisData,
} from "@/lib/domain/types";

/** Model labels in plain words: "benign" is jargon for "normal". */
const modelLabels: Record<MLSignalData["consensusLabel"], string> = {
  benign: "Normal",
  risky: "Looks risky",
  malicious: "Looks malicious",
};

export function getSignalFinding<N extends SignalName>(
  name: N,
  result: SignalResult<SignalPayloadMap[N]>,
): string {
  switch (result.status) {
    case "pending":
      return "Waiting.";
    case "skipped":
      return result.error ?? "Not applicable.";
    case "error":
      return result.error ?? "This check failed.";
    default:
      return result.data
        ? getSignalSummary(name, result.data)
        : "Check complete.";
  }
}

export function getSignalSummary(
  name: SignalName,
  data: SignalPayloadMap[SignalName],
): string {
  switch (name) {
    case "virusTotal": {
      const d = data as VirusTotalData;
      if (d.malicious === 0 && d.suspicious === 0) {
        return "No engines flagged this link.";
      }
      if (d.suspicious === 0) {
        return `${countOf(d.malicious, "engine")} flagged this link as malicious.`;
      }
      if (d.malicious === 0) {
        return `${countOf(d.suspicious, "engine")} flagged this link as suspicious.`;
      }
      return `${countOf(d.malicious, "engine")} flagged this link as malicious, ${d.suspicious} as suspicious.`;
    }
    case "mlEnsemble": {
      const d = data as MLSignalData;
      if (d.consensusLabel === "benign") {
        return "The link's wording and structure look normal.";
      }

      return `The link's wording and structure look ${d.consensusLabel} (risk ${(d.consensusScore * 100).toFixed(0)} of 100).`;
    }
    case "googleSafeBrowsing": {
      const d = data as GoogleSafeBrowsingData;
      return (d.matches?.length ?? 0) > 0
        ? `Google lists this link for ${describeSafeBrowsingThreats(d.matches)}.`
        : "No threat matches.";
    }
    case "threatFeeds": {
      const d = data as ThreatFeedsData;
      if (d.matches?.length) {
        return describeFeedMatches(d.matches);
      }

      if (d.warnings?.length) {
        return "No feed matches, but one or more feed checks had caveats.";
      }

      if (d.sharedPlatformListingsIgnored) {
        return "No matches for this exact URL — see details for listing context.";
      }

      return "No matches in the checked feeds.";
    }
    case "ssl": {
      const d = data as SSLData;
      // Fixed plain sentences; the provider's own wording stays in Notes.
      if (d.noHttps) {
        return "This link never moves to HTTPS, so there's no certificate to check.";
      }
      if (!d.available) {
        // Unavailable covers DNS failures and timeouts too: say what we
        // know (no answer), never that the site refused encryption.
        return "We couldn't check the site's certificate.";
      }

      // Read where an http:// link moves to: named as that site's, as in
      // Summary.
      const whose = d.otherSite
        ? `the certificate at ${d.otherSite}`
        : "the site's certificate";
      if (d.validationState === "trusted") {
        return `${capitalize(whose)} is valid.`;
      }

      if (d.validationState === "warning") {
        return `We couldn't fully verify ${whose}.`;
      }

      // The probe's plain words (`problem`); older results have none.
      return d.problem ?? `${capitalize(whose)} isn't trusted.`;
    }
    case "whois": {
      const d = data as WhoisData;
      if (!d.available) {
        return "Registration records weren't available.";
      }

      return d.ageDays !== null
        ? `Registered ${formatAge(d.ageDays)} ago.`
        : "The registration records don't say when it was registered.";
    }
    case "dns": {
      const d = data as DNSData;
      if (d.subjectType === "ip") {
        return "This link uses a raw IP address instead of a domain name.";
      }

      // No answer about the address is not "no address".
      if (d.warnings?.length) {
        return "We couldn't look up this name's address.";
      }
      // The name may not exist, or have no address: Notes say which.
      if ((d.addresses?.length ?? 0) === 0 && (d.cnames?.length ?? 0) === 0) {
        return "We found no address for this name.";
      }

      const addresses = countOf(
        d.addresses?.length ?? 0,
        "address",
        "addresses",
      );
      return d.unanswered?.includes("MX")
        ? `${addresses}; we couldn't check for mail records.`
        : `${addresses}, ${countOf(d.mx?.length ?? 0, "mail record")}.`;
    }
    case "redirectChain": {
      const d = data as RedirectData;
      // Where a chain stopped is not where it ends (Summary says the same):
      // a last response that still redirects points somewhere the probe
      // doesn't open, and a chain cut off after a redirect never got there.
      const last = d.hops?.at(-1);
      if (d.reachable && last?.location && REDIRECT_STATUSES.has(last.status)) {
        const followed = Math.max(0, d.totalHops - 1);
        return followed > 0
          ? `${countOf(followed, "redirect")}, then one to an address we don't open.`
          : "It redirects to an address we don't open.";
      }
      if (!d.reachable) {
        return d.totalHops > 0
          ? `We saw ${countOf(d.totalHops, "redirect")} but couldn't reach the end.`
          : "The site didn't respond when we tried to open it.";
      }

      if (pageForward(d)) {
        return "The page forwards to an address we didn't check.";
      }
      return d.totalHops === 0
        ? "Resolved without redirects."
        : `${countOf(d.totalHops, "redirect")} to ${d.finalUrl}.`;
    }
  }
}

/**
 * Direct listings keep the feed's own words; a listing of another link on
 * this host must not read as if this one were listed.
 */
function describeFeedMatches(matches: ThreatFeedsData["matches"]): string {
  const direct = matches.filter((match) => !isElsewhereOnHost(match));
  const elsewhere = describeElsewhereListings(matches);

  if (direct.length === 0) {
    return `No listing for this link; ${elsewhere ?? "no feed lists it"}.`;
  }

  const directSentences = [...new Set(direct.map(describeFeedMatch))].join(" ");
  return elsewhere
    ? `${directSentences} ${capitalize(elsewhere)}.`
    : directSentences;
}

export interface DetailEntry {
  label: string;
  value: string;
}

/**
 * Engines that flagged the link come first (malicious, then suspicious),
 * the rest in VirusTotal's alphabetical order: only five rows show, so an
 * unsorted slice could hide every engine that flagged it. Sorting here
 * also orders results saved before this ranking existed.
 */
const flagRank = (category: string) =>
  category === "malicious" ? 0 : category === "suspicious" ? 1 : 2;

const localDay = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString() : null;

/**
 * The expanded evidence for one check: one plain fact per row. `now`
 * anchors what is still running (a certificate valid at the check);
 * `evidenceTime` anchors ages of what was seen ("listed 6 hours ago",
 * certificate age, an expiry already past), so a reopened result's ages
 * count from its check time, as Summary's do.
 * Tests pass fixed times.
 */
export function getSignalDetailEntries(
  name: SignalName,
  data: SignalPayloadMap[SignalName],
  now: number = Date.now(),
  evidenceTime: number = now,
): DetailEntry[] {
  const entries: DetailEntry[] = [];
  const add = (label: string, value: string | null | undefined) => {
    if (value) entries.push({ label, value });
  };

  switch (name) {
    case "virusTotal": {
      const d = data as VirusTotalData;
      add("Engine results", describeEngineBreakdown(d));
      const ranked = [...(d.results ?? [])].sort(
        (a, b) => flagRank(a.category) - flagRank(b.category),
      );
      for (const r of ranked.slice(0, 5)) add(r.engine, r.result || r.category);
      add("Last analyzed", localDay(d.lastAnalysisDate));
      break;
    }
    case "mlEnsemble": {
      const d = data as MLSignalData;
      add(
        "Combined result",
        `${modelLabels[d.consensusLabel]} · risk ${Math.round(d.consensusScore * 100)} of 100`,
      );
      add(
        "Structure checks",
        `${modelLabels[d.lexicalModel.label]} · risk ${Math.round(d.lexicalModel.score * 100)} of 100`,
      );
      if (d.transformerModel) {
        // No percentage: the model's score is its distance from the bar
        // it must clear (lib/server/ml/local-classifier.ts), not a
        // calibrated certainty.
        add("Model reading", modelLabels[d.transformerModel.label]);
      }
      add("Why", d.reasons?.slice(0, 2).join(" "));
      add("Warnings", d.warnings?.join(" "));
      break;
    }
    case "googleSafeBrowsing": {
      const d = data as GoogleSafeBrowsingData;
      for (const m of d.matches ?? []) {
        add(
          capitalize(describeSafeBrowsingThreat(m.threatType)),
          `${m.threatEntryType === "URL" ? "Link" : capitalize(humanizeToken(m.threatEntryType))} on ${m.platformType === "ANY_PLATFORM" ? "any platform" : humanizeToken(m.platformType)}`,
        );
      }
      break;
    }
    case "threatFeeds": {
      const d = data as ThreatFeedsData;
      for (const m of d.matches ?? []) {
        add(feedDisplayNames[m.feed], describeFeedFinding(m));
        // The row right after its feed, so each date names one listing.
        const listedAt = m.listedAt ? Date.parse(m.listedAt) : Number.NaN;
        if (Number.isFinite(listedAt)) {
          add("Listed", `${formatElapsed(evidenceTime - listedAt)} ago`);
        }
      }
      add("Notes", d.observations?.join(" "));
      add("Warnings", d.warnings?.join(" "));
      break;
    }
    case "ssl": {
      const d = data as SSLData;
      // No certificate in the link's path: nothing to list beyond the row.
      if (d.noHttps) break;
      add("Validation", d.validationState);
      add("Issuer", d.issuer || "Unknown");
      add("Subject", d.subject || "Unknown");
      add("Valid from", localDay(d.validFrom) ?? "Unknown");
      add("Valid to", localDay(d.validTo) ?? "Unknown");
      const expiry = describeCertificateExpiry(d, now, evidenceTime);
      if (expiry) entries.push(expiry);
      const ageDays = daysSince(d.validFrom, evidenceTime);
      add("Certificate age", ageDays === null ? null : countOf(ageDays, "day"));
      if (d.protocol && /^TLSv\d/.test(d.protocol)) {
        add("TLS version", d.protocol.replace(/^TLSv/, "TLS "));
      }
      add("Self-signed", d.selfSigned ? "Yes" : null);
      add("SHA-256", d.fingerprint256 && shortenFingerprint(d.fingerprint256));
      add("Notes", d.observations?.join(" "));
      break;
    }
    case "whois": {
      const d = data as WhoisData;
      add("Lookup", d.available ? "Available" : "Unavailable");
      add("Registrar", d.registrar || "Unknown");
      add("Registered", localDay(d.registeredAt) ?? "Unknown");
      add("Expires", localDay(d.expiresAt) ?? "Unknown");
      add("Notes", d.observations?.join(" "));
      break;
    }
    case "dns": {
      const d = data as DNSData;
      const COULD_NOT_CHECK = "Couldn't check";
      // An empty list means "none" only when the lookup answered.
      const failed = (type: string) => d.unanswered?.includes(type) ?? false;
      const listed = (values: string[] | undefined, type: string) =>
        values?.join(", ") || (failed(type) ? COULD_NOT_CHECK : null);
      const addresses = d.addresses?.join(", ");
      // IPv4 and IPv6 alike, or the link's own IP address.
      add(
        "Addresses",
        addresses || (failed("A") || failed("AAAA") ? COULD_NOT_CHECK : "None"),
      );
      // One family answered; say so when the other didn't.
      if (addresses && failed("A")) add("IPv4 addresses", COULD_NOT_CHECK);
      if (addresses && failed("AAAA")) add("IPv6 addresses", COULD_NOT_CHECK);
      if (d.hosting) {
        add(
          "Network",
          describeHostingNetwork(d.hosting, d.addresses?.length ?? 0),
        );
      }
      add("CNAME", listed(d.cnames, "CNAME"));
      add("MX records", listed(d.mx, "MX") ?? "None");
      add("Nameservers", listed(d.nameservers, "NS"));
      add(
        "TXT records",
        d.txt?.length ? describeTxtRecords(d.txt) : listed([], "TXT"),
      );
      add("Reverse DNS", listed(d.reverseHostnames, "PTR"));
      add("Anomalies", d.anomalies?.join(" "));
      add("Notes", d.observations?.join(" "));
      add("Warnings", d.warnings?.join(" "));
      break;
    }
    case "redirectChain": {
      const d = data as RedirectData;
      // SignalRow renders exactly these entries, so the hop list itself
      // must be here - each observed response, in order.
      entries.push(
        ...(d.hops ?? []).map((hop) => ({
          label: `${hop.status}`,
          value: hop.location ? `${hop.url} → ${hop.location}` : hop.url,
        })),
      );
      add("What happened", d.terminalError);
      if (d.content) {
        const page = d.content;
        const senders = page.crossOriginPasswordFormHosts ?? [];
        const frames = countOf(page.iframeCount, "iframe");
        add("Page title", page.title);
        if (page.crossOriginFormHosts.length) {
          add(
            "Cross-origin forms",
            `Submits to ${page.crossOriginFormHosts.join(", ")}`,
          );
        }
        if (page.passwordInputCount > 0) {
          add(
            "Credential fields",
            `${countOf(page.passwordInputCount, "password input")} on the final page`,
          );
        }
        if (senders.length) {
          add("Password form", `Sends the password to ${formatList(senders)}`);
        }
        if (page.iframeCount > 0) {
          add(
            "Iframes",
            page.hiddenIframeCount > 0
              ? `${frames}, ${page.hiddenIframeCount} hidden`
              : frames,
          );
        }
        add("Obfuscation hints", page.obfuscationHints.join(", "));
        add("Meta refresh", page.metaRefreshTarget);
      }
      add("Notes", d.observations?.join(" "));
      break;
    }
  }
  return entries;
}

const DAY_MS = 1000 * 60 * 60 * 24;

/** "7 malicious, 2 suspicious, 40 harmless, 21 undetected"; null with no engine counts. */
function describeEngineBreakdown(d: VirusTotalData): string | null {
  const { malicious, suspicious, harmless, undetected } = d;
  if (!malicious && !suspicious && !harmless && !undetected) return null;
  return `${malicious} malicious, ${suspicious} suspicious, ${harmless} harmless, ${undetected} undetected`;
}

/**
 * Days until expiry, from `validTo` against `now` so a saved result does
 * not repeat the scan day's count.
 * An expiry already past at the check is something the check saw, so it
 * counts from `evidenceTime`, as Summary and the verdict's reason do.
 * Expired is decided before rounding: a certificate that lapsed six hours
 * ago is expired, not "less than a day" from expiring. `validTo` itself is
 * the last valid instant (RFC 5280).
 */
function describeCertificateExpiry(
  d: SSLData,
  now: number,
  evidenceTime: number,
): DetailEntry | null {
  const validTo = Date.parse(d.validTo ?? "");
  if (Number.isNaN(validTo)) return null;
  const remainingMs = validTo - (validTo < evidenceTime ? evidenceTime : now);
  const days = Math.floor(Math.abs(remainingMs) / DAY_MS);
  const duration = days === 0 ? "less than a day" : countOf(days, "day");
  return remainingMs < 0
    ? { label: "Expired", value: `${duration} ago` }
    : { label: "Expires in", value: duration };
}

/** "AB:CD:EF:01…6E:7F:80:91": enough to compare, short enough to read. */
export function shortenFingerprint(fingerprint: string): string {
  const pairs = fingerprint.split(":");
  const isHexPairs =
    pairs.length > 8 && pairs.every((pair) => /^[0-9a-f]{2}$/i.test(pair));
  return isHexPairs
    ? `${pairs.slice(0, 4).join(":")}…${pairs.slice(-4).join(":")}`.toUpperCase()
    : fingerprint;
}

/** "AS64500 EXAMPLE-NET, registered in NL": never where the server is. */
export function describeHostingNetwork(
  hosting: HostingNetwork,
  addressCount: number,
): string {
  const forAddress = addressCount > 1 ? ` (for ${hosting.ip})` : "";
  if (hosting.asn === null) {
    return `No network routes this address publicly${forAddress}`;
  }

  const network = hosting.asName
    ? `AS${hosting.asn} ${hosting.asName}`
    : `AS${hosting.asn}`;
  const country = hosting.registeredCountry
    ? `, registered in ${hosting.registeredCountry}`
    : "";
  return `${network}${country}${forAddress}`;
}

const TXT_KINDS: ReadonlyArray<[RegExp, string]> = [
  [/^v=spf1(\s|$)/i, "SPF"],
  [/^v=DMARC1(;|\s|$)/i, "DMARC"],
  [/^google-site-verification=/i, "Google site verification"],
  [/^MS=ms\d+/i, "Microsoft 365 verification"],
  [/^facebook-domain-verification=/i, "Facebook domain verification"],
  [/^apple-domain-verification=/i, "Apple domain verification"],
  [/^atlassian-domain-verification=/i, "Atlassian domain verification"],
  [/^docusign=/i, "DocuSign domain verification"],
  [/verification[=:]/i, "domain verification"],
];

/**
 * "3 records: SPF, Google site verification, and 1 other". Names the kinds
 * it recognises and counts the rest; raw TXT values are never shown.
 */
export function describeTxtRecords(records: readonly string[]): string {
  const kinds = new Set<string>();
  let other = 0;

  for (const record of records) {
    const kind = TXT_KINDS.find(([pattern]) => pattern.test(record.trim()));
    if (kind) {
      kinds.add(kind[1]);
    } else {
      other += 1;
    }
  }

  const total = countOf(records.length, "record");
  if (kinds.size === 0) {
    return total;
  }

  const parts = [...kinds, ...(other > 0 ? [countOf(other, "other")] : [])];
  return `${total}: ${formatList(parts)}`;
}
