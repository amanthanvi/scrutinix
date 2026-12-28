import { isBlockedHostname } from "@/lib/domain/blocked-address";

export interface NormalizedUrl {
  input: string;
  normalizedUrl: string;
  hostname: string;
  protocol: "http:" | "https:";
}

export type UrlValidationResult =
  | {
      ok: true;
      value: NormalizedUrl;
    }
  | {
      ok: false;
      error: string;
    };

const MAX_URL_LENGTH = 2048;
const TOO_LONG = "That link is too long to check (over 2,048 characters).";

/**
 * The link as Scrutinix checks it, or why it can't be checked. The length
 * limit holds for the normalized link it returns, which every later
 * boundary (`/share`'s redirect, `?url=`, the analyze routes) receives:
 * measured as typed, `https://example.com/` and 400 × "é" passed here at
 * 420 characters and then failed there at 2,420 percent-encoded. Input
 * over the limit as typed is refused before it is parsed.
 */
export function normalizeUrlInput(input: string): UrlValidationResult {
  const trimmed = input.trim();

  if (!trimmed) {
    return { ok: false, error: "Paste a link to check." };
  }

  if (trimmed.length > MAX_URL_LENGTH) {
    return { ok: false, error: TOO_LONG };
  }

  // Do not let a browser turn a pasted sentence or a second address
  // into part of a path or query. Encoded spaces in a URL still work.
  if (/\s/.test(trimmed)) {
    return {
      ok: false,
      error: "That doesn't look like one link. Check for spaces.",
    };
  }

  const candidate = withDefaultScheme(trimmed);

  let url: URL;

  try {
    url = new URL(candidate);
  } catch {
    return {
      ok: false,
      error: "That doesn't look like a web link. Check it and try again.",
    };
  }

  if (!["http:", "https:"].includes(url.protocol)) {
    return {
      ok: false,
      error: "Only web links (http or https) can be checked.",
    };
  }

  const hostname = url.hostname.toLowerCase();

  // Chromium can retain spaces in a parsed host as %20. Other engines
  // and Node reject it. Catch it before previewing or starting a batch.
  if (!hostname || /[%\s]/.test(hostname)) {
    return { ok: false, error: "That link is missing a site name." };
  }

  if (isPrivateHostname(hostname)) {
    return {
      ok: false,
      error: "Links to your own computer or private network can't be checked.",
    };
  }

  if (
    (url.protocol === "http:" && url.port === "80") ||
    (url.protocol === "https:" && url.port === "443")
  ) {
    url.port = "";
  }

  url.hash = "";

  const normalizedUrl = url.toString();
  if (normalizedUrl.length > MAX_URL_LENGTH) {
    return { ok: false, error: TOO_LONG };
  }

  return {
    ok: true,
    value: {
      input: trimmed,
      normalizedUrl,
      hostname,
      protocol: url.protocol as "http:" | "https:",
    },
  };
}

/** "example.com" → "https://example.com"; a link with a scheme is kept. */
function withDefaultScheme(input: string): string {
  return /^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(input) ? input : `https://${input}`;
}

/**
 * The normalized link with the fragment it was typed with ("#/login" in a
 * client-routed app), for showing the link only. A fragment never reaches
 * the server, a scan, or a cache key, which use `normalizedUrl`.
 */
export function displayUrlOf(value: NormalizedUrl): string {
  try {
    const { hash } = new URL(withDefaultScheme(value.input));
    return hash ? `${value.normalizedUrl}${hash}` : value.normalizedUrl;
  } catch {
    return value.normalizedUrl;
  }
}

type LinkParts = Pick<
  URL,
  | "href"
  | "protocol"
  | "username"
  | "hostname"
  | "port"
  | "pathname"
  | "search"
  | "hash"
>;

/**
 * Where the host is in a normalized link: after any credentials, which
 * encode "/", "\" and "@". It holds only what the URL standard allows.
 */
const NORMALIZED_HOST =
  /^(https?:\/\/(?:[^@/?#\\]*@)?)([a-z\d!"$&'()*+,.;=_`{}~-]+)(?=[:/?#]|$)/;

/** What a browser may refuse or re-spell in a host the server accepted. */
const UNEVEN = /xn--|\*/g;

/**
 * The parts of a link the server normalized, without any password, in any
 * browser. Firefox refuses some internationalized hosts Node accepts, such
 * as "xn--ab-h8e.example.org", and Chromium writes "*" as "%2A". For those,
 * read the host as text and let the browser check the rest around a plain
 * stand-in: "z", since "a" would make a number of "0x*". Null for anything
 * else that isn't a URL. Never a way to accept what someone typed: that is
 * `normalizeUrlInput`.
 */
export function linkParts(url: string): LinkParts | null {
  try {
    const link = withoutPassword(url);
    if (!link.hostname.includes("%")) return link;
  } catch {
    // Refused: read its host below.
  }
  const [start, before, host] = NORMALIZED_HOST.exec(url) ?? [];
  if (!start || !host || host.search(UNEVEN) < 0) return null;
  try {
    const plain = host.replace(UNEVEN, "z");
    const { href, protocol, username, hostname, port, pathname, search, hash } =
      withoutPassword(`${before}${plain}${url.slice(start.length)}`);
    // In a link nobody normalized, the match could be the login name.
    if (hostname !== plain) return null;
    return {
      href: href.replace(NORMALIZED_HOST, (_, left) => left + host),
      protocol,
      username,
      hostname: host,
      port,
      pathname,
      search,
      hash,
    };
  } catch {
    return null;
  }
}

function withoutPassword(url: string): URL {
  const link = new URL(url);
  link.password = "";
  return link;
}

/**
 * A local reminder only. A link without these clues can still be private.
 * `url` is normalized: the browser's own check of a draft, or the server's.
 */
export function mayBeOneTimeLink(url: string): boolean {
  const parts = linkParts(url);
  if (!parts) return false;
  return (
    /(?:^|[/_-])(?:reset[-_]?password|password[-_]?reset|magic[-_]?link|one[-_]?time|verify[-_]?email)(?:$|[/_.-])/i.test(
      parts.pathname,
    ) ||
    [...new URLSearchParams(parts.search).keys()].some((key) =>
      /^(?:(?:access|auth|reset|login|verification|id)[_-]?)?token$|^(?:otp|magic[_-]?link|reset[_-]?code)$/i.test(
        key,
      ),
    )
  );
}

export function createCacheKey(normalizedUrl: string) {
  // The WHATWG URL parser already lowercased the hostname during
  // normalization. Lowercasing the whole URL here would collide distinct
  // case-sensitive paths (/AdminPanel vs /adminpanel) onto one entry.
  return normalizedUrl;
}

export function formatDisplayUrl(url: string) {
  const parsed = normalizeUrlInput(url);
  // This browser can refuse a link the server normalized.
  const link = parsed.ok ? parsed.value.normalizedUrl : url;
  return link.replace(/^https?:\/\//, "");
}

export function simplifyUrlForMatching(url: string) {
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    const withoutTrailingSlash = parsed.toString().replace(/\/$/, "");
    return withoutTrailingSlash;
  } catch {
    return url.replace(/\/$/, "");
  }
}

/**
 * A URL's host as a resolver or `isIP` reads it. WHATWG URL keeps an IPv6
 * literal's brackets ("[2606:4700::1111]"); the address is what is inside.
 */
export function bareHostname(url: string | URL): string {
  return new URL(url).hostname.replace(/^\[(.*)\]$/, "$1");
}

export function isPrivateHostname(hostname: string) {
  return isBlockedHostname(hostname);
}

/**
 * Hostname of a URL, lowercased; null when it does not parse. Here rather
 * than in `link-anatomy.ts`, which the browser loads only with the link
 * parser: the page needs a host before the parser arrives.
 */
export function hostOf(url: string): string | null {
  return linkParts(url)?.hostname.toLowerCase().replace(/\.$/, "") || null;
}
