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

/**
 * "example.com" → "https://example.com"; a link with a scheme is kept. A
 * scheme can hold dots, so "example.com:8080/login" would read as one: a
 * dotted name (or localhost) before a port number is a site.
 */
function withDefaultScheme(input: string): string {
  const site = /^(?:[a-z\d-]+(?:\.[a-z\d-]+)+|localhost):\d{1,5}(?:[/?#]|$)/i;
  return /^[a-z][a-z\d+\-.]*:/i.test(input) && !site.test(input)
    ? input
    : `https://${input}`;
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

/** A local reminder only. A link without these clues can still be private. */
export function mayBeOneTimeLink(input: string): boolean {
  const result = normalizeUrlInput(input);
  if (!result.ok) return false;
  const { pathname, searchParams } = new URL(result.value.normalizedUrl);
  return (
    /(?:^|[/_-])(?:reset[-_]?password|password[-_]?reset|magic[-_]?link|one[-_]?time|verify[-_]?email)(?:$|[/_.-])/i.test(
      pathname,
    ) ||
    [...searchParams.keys()].some((key) =>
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
  if (!parsed.ok) {
    return url;
  }

  return parsed.value.normalizedUrl.replace(/^https?:\/\//, "");
}

export function simplifyUrlForMatching(url: string) {
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    // "https://listed.example./" opens the same site as without the dot.
    parsed.hostname = parsed.hostname.replace(/\.$/, "");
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
  try {
    return new URL(url).hostname.toLowerCase().replace(/\.$/, "") || null;
  } catch {
    return null;
  }
}
