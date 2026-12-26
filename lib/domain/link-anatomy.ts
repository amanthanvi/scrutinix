import type { parse as tldtsParse } from "tldts";

import { IMPERSONATED_BRAND_SET } from "@/lib/domain/impersonated-brands";

/**
 * Isomorphic link anatomy: which site a link really belongs to (its
 * registered domain, not the organisation behind it), and whether its
 * subdomain spells out somebody else's domain.
 *
 * The Public Suffix List parser is passed in rather than imported, so this
 * module carries no runtime dependency: the server
 * (`lib/domain/registrable-domain.ts`) hands it tldts' static `parse`, and
 * the browser loads tldts lazily (`hooks/use-link-anatomy.ts`) only once a
 * scan starts or a result shows. The `import type` above is erased at build.
 * In the browser this module rides in that same lazy chunk
 * (`lib/client/link-parser.ts`): nothing on the page imports it directly,
 * so helpers the page needs before the parser arrives (`hostOf`) live in
 * `url.ts`.
 */
export type ParseHostname = typeof tldtsParse;

export interface LinkAnatomy {
  /**
   * The URL as parsed: the full value, for titles and copy. A password in
   * the link is removed, so a title or copy never echoes a credential.
   */
  href: string;
  /** "https" or "http", without "://". */
  scheme: string;
  /**
   * The decoded login name before "@" ("paypal.com" in
   * https://paypal.com@secure-login.xyz/), or "". Browsers ignore it when
   * choosing the site, which is why look-alikes use it. Never the password.
   */
  userinfo: string;
  /** Labels left of the registered domain, without the trailing dot. */
  subdomain: string;
  /** Public-Suffix-List registrable domain, or the host for IPs. */
  registeredDomain: string;
  /** ":8443" when the link names a non-default port, else "". */
  port: string;
  /** Path, query, and fragment; "" when the path is only "/". */
  path: string;
  isIp: boolean;
  /**
   * A different domain spelled inside the subdomain or the login name, as
   * "paypal.com" in paypal.com.secure-login.xyz: what the link pretends to
   * be. Null when nothing impersonates.
   */
  impersonates: string | null;
}

/**
 * The registrable domain (eTLD+1). Private suffixes count, so independent
 * tenants such as safe.github.io do not collapse to a shared platform
 * domain; IP literals and single-label hosts come back unchanged.
 */
export function registrableDomainOf(
  parse: ParseHostname,
  hostname: string,
): string {
  const normalized = hostname.trim().toLowerCase().replace(/\.$/, "");
  if (!normalized) {
    return normalized;
  }

  return parse(normalized, { allowPrivateDomains: true }).domain ?? normalized;
}

/** Split an http(s) URL into its anatomy; null for anything else. */
export function splitLinkAnatomy(
  parse: ParseHostname,
  url: string,
): LinkAnatomy | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }

  const scheme = parsed.protocol.replace(/:$/, "");
  if (scheme !== "http" && scheme !== "https") {
    return null;
  }

  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  const isIp =
    host.startsWith("[") || Boolean(parse(host.replace(/^\[|\]$/g, "")).isIp);
  const registeredDomain = isIp ? host : registrableDomainOf(parse, host);
  const subdomain =
    !isIp && host.endsWith(`.${registeredDomain}`)
      ? host.slice(0, -registeredDomain.length - 1)
      : "";
  const rawPath = `${parsed.pathname}${parsed.search}${parsed.hash}`;
  const userinfo = decodeUserinfo(parsed.username);
  parsed.password = "";

  return {
    href: parsed.href,
    scheme,
    userinfo,
    subdomain,
    registeredDomain,
    port: parsed.port ? `:${parsed.port}` : "",
    path: rawPath === "/" ? "" : rawPath,
    isIp,
    // An IP address has no subdomain, but its link can carry a login name.
    impersonates:
      findImpersonatedDomain(parse, subdomain, registeredDomain) ??
      findImpersonatedLogin(parse, userinfo, registeredDomain),
  };
}

function decodeUserinfo(username: string): string {
  if (!username) return "";
  try {
    return decodeURIComponent(username);
  } catch {
    return username;
  }
}

/**
 * The domain a link's login name spells out, as "paypal.com" in
 * https://www.paypal.com@secure-login.xyz/. Unlike the subdomain search, a
 * single whole run ("paypal.com") counts, because the login name is not
 * part of the host at all.
 *
 * Characters a hostname can't hold separate one name from the next, so
 * "https://www.paypal.com/signin" and "paypal.com:443" (written with %2F
 * and %3A) count. "@" doesn't separate: an email address used as a login
 * ("me@gmail.com") is no look-alike. NFKC turns full-width letters and
 * dots into the ones they pass for.
 */
function findImpersonatedLogin(
  parse: ParseHostname,
  userinfo: string,
  registeredDomain: string,
): string | null {
  const names = userinfo
    .normalize("NFKC")
    .toLowerCase()
    .split(/[^\p{L}\p{M}\p{N}.。_@-]+/u);
  for (const name of names) {
    const labels = name.split(/[.。]/).filter(Boolean);
    const found = findDomainInLabels(parse, labels, registeredDomain);
    if (found) return found;
  }
  return null;
}

/**
 * Suffixes people read as "a website address" on any name. Newer generic
 * TLDs such as .app or .zip are left out: "mail.app.example.com" and
 * "files.zip.example.com" are ordinary hostnames far more often than they
 * are look-alikes. Multi-label public suffixes (co.uk, com.au) count too.
 *
 * Two-letter country codes are different: regional and tenant hostnames
 * put them in the subdomain all the time (acme.us.auth0.com,
 * shop.de.example.com, news.uk.example.com). A "name.cc" run counts only
 * when the name is a frequently impersonated brand (amazon.de, paypal.fr).
 *
 * "int" and "mil" are brand-gated the same way: they are common
 * environment labels (internal, integration) in ordinary hostnames such as
 * api.int.example.com. "edu" stays recognised (cs.mit.edu.example.com).
 */
const RECOGNISED_SUFFIXES = new Set([
  "com",
  "net",
  "org",
  "gov",
  "edu",
  "info",
  "biz",
]);

const BRAND_GATED_SUFFIXES = new Set(["int", "mil"]);

/**
 * Find a domain spelled inside the subdomain. Both "www.paypal.com.signin"
 * and "paypal.com.malicious" surface paypal.com. Paths are never searched.
 * A path naming a domain (/wiki/Example.com, /report.pdf) is ordinary.
 */
export function findImpersonatedDomain(
  parse: ParseHostname,
  subdomain: string,
  registeredDomain: string,
): string | null {
  return findDomainInLabels(
    parse,
    subdomain.split(".").filter(Boolean),
    registeredDomain,
  );
}

function findDomainInLabels(
  parse: ParseHostname,
  labels: string[],
  registeredDomain: string,
): string | null {
  for (let start = 0; start < labels.length - 1; start += 1) {
    let candidate = labels[start]!;
    // "www.com" in www.com.example.com is a host prefix, not a site.
    if (candidate === "www") continue;
    // A one- or two-letter name reads as a website before "com" or "co"
    // (x.com, hp.com, ee.co.uk). Anywhere else it is an ordinary hostname
    // far more often (qa.net.example.com, la.ca.us.example.com).
    if (candidate.length < 3 && !/^com?$/.test(labels[start + 1]!)) continue;

    // A login can be much longer than a hostname. tldts rejects names over
    // 255 characters. Keep the longest match at the earliest starting label.
    let match: string | null = null;
    for (let end = start + 1; end < labels.length; end += 1) {
      candidate += "." + labels[end]!;
      if (candidate.length > 255) break;
      const found = recognisedDomain(parse, candidate);
      if (found && found !== registeredDomain) match = found;
    }
    if (match) return match;
  }

  return null;
}

function recognisedDomain(
  parse: ParseHostname,
  candidate: string,
): string | null {
  const parsed = parse(candidate, { allowPrivateDomains: false });
  const name = parsed.domainWithoutSuffix;
  const suffix = parsed.publicSuffix;
  // The run must be exactly a domain: "paypal.com.apple.com" parses as
  // apple.com, but what it spells first is paypal.com (a shorter run).
  if (parsed.domain !== candidate || !parsed.isIcann || !suffix || !name) {
    return null;
  }
  const recognised =
    RECOGNISED_SUFFIXES.has(suffix) ||
    suffix.includes(".") ||
    ((/^[a-z]{2}$/.test(suffix) || BRAND_GATED_SUFFIXES.has(suffix)) &&
      IMPERSONATED_BRAND_SET.has(name));
  return recognised ? parsed.domain : null;
}
