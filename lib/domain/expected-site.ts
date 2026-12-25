import {
  splitLinkAnatomy,
  type LinkAnatomy,
  type ParseHostname,
} from "@/lib/domain/link-anatomy";
import { ownershipSentence } from "@/lib/domain/verdict-guidance";

/**
 * "Were you expecting…?": compare the site someone expected (a domain like
 * paypal.com, or a brand name like PayPal) with the site a link really
 * belongs to, the way a bank checks a payee's name before a transfer.
 * Runs in the browser on the link's anatomy; nothing is sent anywhere.
 *
 * A match only says the link belongs to the domain they typed, never that
 * it is safe: the scan still checks the rest. A brand name is never
 * compared either way, because we don't know which domains a brand owns:
 * "paypal.xyz" carries PayPal's name, and live.com is Microsoft's without it.
 */
export interface ExpectedSiteComparison {
  /**
   * "match": the link belongs to the expected site. "mismatch": it belongs
   * to another site. "unknown": the answer names no site we can compare.
   */
  outcome: "match" | "mismatch" | "unknown";
  sentence: string;
}

const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;

/**
 * The site something typed as an address names, worked out as the link's own
 * anatomy is ("https://www.paypal.com/login" is paypal.com, "you.github.io"
 * its own site, "2606:4700::1111" is "[2606:4700::1111]"); null for a name,
 * and only that much ever survives submission. A name can hold a dot too
 * (E.ON, Dr.Martens), so without "https://" it needs an ending sites really
 * use, or to be the link's own domain (`owner`).
 */
export function expectedAddress(
  parse: ParseHostname,
  value: string,
  owner?: string,
): string | null {
  const expected = value.trim();
  if (/\s/.test(expected)) return null;
  const isLink = HAS_SCHEME.test(expected);
  const host = isLink ? "" : (expected.split(/[/?#]/, 1)[0] ?? "");
  const bareIp = !host.startsWith("[") && Boolean(parse(host).isIp);
  // A bare IPv6 address (two or more colons) needs brackets to be a link;
  // an IPv4 address with a port is a link as typed.
  const site = bareIp && host.split(":").length > 2 ? `[${host}]` : host;
  const typed = splitLinkAnatomy(
    parse,
    isLink ? expected : `https://${site}${expected.slice(host.length)}`,
  );
  if (!typed) return null;
  if (typed.isIp) {
    // "7" and "1.1" parse as addresses too, but were typed as names.
    return isLink || bareIp || host.startsWith("[")
      ? typed.registeredDomain
      : null;
  }
  const { domain, isIcann, isPrivate } = parse(typed.registeredDomain, {
    allowPrivateDomains: true,
  });
  return isLink || isIcann || isPrivate || domain === owner ? domain : null;
}

export function compareExpectedSite(
  parse: ParseHostname,
  anatomy: Pick<LinkAnatomy, "registeredDomain" | "impersonates">,
  rawExpected: string,
): ExpectedSiteComparison | null {
  const expected = rawExpected.trim();
  if (!expected) return null;
  const owner = anatomy.registeredDomain.toLowerCase();

  const domain = expectedAddress(parse, expected, owner);
  if (domain) {
    if (domain === owner) {
      return { outcome: "match", sentence: `Matches ${domain}.` };
    }
    // A look-alike's anatomy, beside this answer, already says whose site
    // the link is: answer without saying it twice.
    if (anatomy.impersonates) {
      return {
        outcome: "mismatch",
        sentence:
          domain === anatomy.impersonates
            ? `No. The link only spells out ${domain}.`
            : `No. This link doesn't belong to ${domain}.`,
      };
    }
    return { outcome: "mismatch", sentence: ownershipSentence(owner, domain) };
  }

  // A name: never a match or a mismatch, only whose site it is.
  if (!/[\p{L}\p{N}]/u.test(expected)) return null;
  return {
    outcome: "unknown",
    sentence: `We can't tell from a name whether ${owner} is ${expected}'s site. Type its address to compare.`,
  };
}
