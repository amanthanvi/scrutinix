import { getRegistrableDomain } from "@/lib/domain/registrable-domain";
import type { PageContentFindings } from "@/lib/domain/types";

const MAX_TITLE_LENGTH = 200;
const MAX_FORM_HOSTS = 5;
const MAX_HINTS = 6;
/** What one kind of tag may read past a ">" in a page (see `readTags`). */
const MAX_ATTRIBUTES_PAST_BRACKET = 5_000;

/**
 * Regex-based phishing heuristics over the first chunk of a page's HTML.
 * Deliberately parser-free: the input is capped (~64KB), adversarial, and we
 * only extract coarse indicators - a full HTML parser would add a dependency
 * without changing any verdict.
 */
export function analyzePageContent(
  html: string,
  finalUrl: string,
): PageContentFindings {
  // The capture can stop inside a tag. Only the coarse counts and text
  // hints include that tail. Scan complete tags once per pattern.
  const complete = html.slice(0, html.lastIndexOf(">") + 1);

  return {
    title: extractTitle(complete),
    ...extractFormFindings(complete, finalUrl),
    passwordInputCount: countPasswordInputs(html),
    iframeCount: html.match(/<iframe\b/gi)?.length ?? 0,
    hiddenIframeCount: countHiddenIframes(complete),
    obfuscationHints: extractObfuscationHints(html),
    metaRefreshTarget: extractMetaRefreshTarget(complete, finalUrl),
  };
}

function extractTitle(html: string): string | null {
  const open = /<title[^>]*>/i.exec(html);
  if (!open) return null;
  const rest = html.slice(open.index + open[0].length);
  const end = rest.search(/<\/title>/i);
  if (end < 0) return null;
  const title = decodeReferences(rest.slice(0, end))
    .replace(/\s+/g, " ")
    .trim();
  return title ? title.slice(0, MAX_TITLE_LENGTH) : null;
}

function extractFormFindings(
  html: string,
  finalUrl: string,
): Pick<
  PageContentFindings,
  "crossOriginFormHosts" | "crossOriginPasswordFormHosts"
> {
  let pageUrl: URL;
  let pageDomain: string;
  try {
    pageUrl = new URL(finalUrl);
    pageDomain = getRegistrableDomain(pageUrl.hostname);
  } catch {
    return {
      crossOriginFormHosts: [],
      crossOriginPasswordFormHosts: [],
    };
  }

  const documentBaseUrl = extractDocumentBaseUrl(html, pageUrl);
  // Reuse the destination, never another form’s password evidence.
  const resolved = new Map<string, string | null>();
  const hosts = new Set<string>();
  const passwordHosts = new Set<string>();
  const passwordInputs = extractPasswordInputs(html);
  const submitControls = extractSubmitControls(html);
  const closePattern = /<\/form\s*>/gi;
  let contentEnd = 0;

  for (const form of readTags(html, "form")) {
    const action = form.attributes.get("action");
    const destinations = action?.trim() ? [action] : [];

    // Consecutive opening tags can share a close or the end of the capture.
    const contentStart = form.end;
    if (contentEnd < contentStart) {
      closePattern.lastIndex = contentStart;
      contentEnd = closePattern.exec(html)?.index ?? html.length;
    }
    const formId = form.attributes.get("id");
    const owns = (control: FormControl) =>
      control.ownerId !== null
        ? Boolean(formId) && control.ownerId === formId
        : control.index >= contentStart && control.index < contentEnd;

    for (const control of submitControls) {
      if (owns(control)) {
        destinations.push(control.formAction);
      }
    }

    const ownsPassword = passwordInputs.some(owns);
    for (const destination of destinations) {
      let host = resolved.get(destination);
      if (host === undefined) {
        host = otherSite(destination, documentBaseUrl, pageDomain);
        resolved.set(destination, host);
      }
      if (!host) continue;
      if (hosts.size < MAX_FORM_HOSTS) hosts.add(host);
      if (passwordHosts.size < MAX_FORM_HOSTS && ownsPassword) {
        passwordHosts.add(host);
      }
    }
  }

  return {
    crossOriginFormHosts: [...hosts],
    crossOriginPasswordFormHosts: [...passwordHosts],
  };
}

function otherSite(destination: string, base: URL, pageDomain: string) {
  let target: URL;
  try {
    target = new URL(destination, base);
  } catch {
    return null;
  }
  if (target.protocol !== "http:" && target.protocol !== "https:") return null;
  return getRegistrableDomain(target.hostname) !== pageDomain
    ? target.hostname
    : null;
}

interface FormControl {
  index: number;
  ownerId: string | null;
}

interface SubmitControl extends FormControl {
  formAction: string;
}

// The displayed count includes an input the capture cut off. Form ownership
// below requires a complete one.
function countPasswordInputs(html: string): number {
  return readTags(html, "input").filter(isPasswordInput).length;
}

function isPasswordInput({ attributes }: Tag): boolean {
  return attributes.get("type")?.toLowerCase() === "password";
}

function extractPasswordInputs(html: string): FormControl[] {
  return readTags(html, "input")
    .filter(isPasswordInput)
    .map(({ index, attributes }) => ({
      index,
      ownerId: attributes.get("form") ?? null,
    }));
}

function extractSubmitControls(html: string): SubmitControl[] {
  const controls: SubmitControl[] = [];

  for (const tag of readTags(html, "button|input")) {
    if (!isSubmitControl(tag) || tag.attributes.has("disabled")) {
      continue;
    }

    const formAction = tag.attributes.get("formaction")?.trim();
    if (!formAction) {
      continue;
    }

    controls.push({
      index: tag.index,
      ownerId: tag.attributes.get("form") ?? null,
      formAction,
    });
  }

  return controls;
}

function isSubmitControl({ name, attributes }: Tag): boolean {
  const type = attributes.get("type")?.toLowerCase();
  if (name === "input") {
    return type === "submit" || type === "image";
  }

  if (type === "submit") {
    return true;
  }
  if (type === "button" || type === "reset") {
    return false;
  }
  return !attributes.has("command") && !attributes.has("commandfor");
}

function extractDocumentBaseUrl(html: string, fallbackUrl: URL): URL {
  for (const { attributes } of readTags(html, "base")) {
    const href = attributes.get("href");
    if (href === undefined) {
      continue;
    }

    try {
      const baseUrl = new URL(href, fallbackUrl);
      return baseUrl.protocol === "data:" || baseUrl.protocol === "javascript:"
        ? fallbackUrl
        : baseUrl;
    } catch {
      return fallbackUrl;
    }
  }

  return fallbackUrl;
}

function countHiddenIframes(html: string): number {
  return readTags(html, "iframe").filter(
    ({ attributes }) =>
      /display\s*:\s*none|visibility\s*:\s*hidden/i.test(
        attributes.get("style") ?? "",
      ) ||
      ["width", "height"].some((side) =>
        /^\s*0(?![\d.])/.test(attributes.get(side) ?? ""),
      ),
  ).length;
}

/**
 * Each sign is a fact of its own: a decoder, or a long encoded payload.
 * `document.write(unescape(…))` is one decoder call, not two signs, because
 * ordinary loaders are written that way (Google Analytics' old ga.js). The
 * phishing wrapper that writes a whole page like that still shows two: the
 * decoder and the payload.
 */
const OBFUSCATION_PATTERNS: Array<{ pattern: RegExp; hint: string }> = [
  { pattern: /\beval\s*\(/, hint: "eval() call" },
  { pattern: /\bunescape\s*\(/, hint: "unescape() call" },
  { pattern: /\batob\s*\(/, hint: "atob() base64 decoding" },
  { pattern: /String\.fromCharCode/, hint: "String.fromCharCode decoding" },
  {
    // A string that opens with an escaped tag and holds ten or more. A
    // loader has two for each script; an inline SVG opens with "data:".
    pattern: /["'`](?:\s|%0[9ad]|%20)*%3c(?:(?:(?!%3c)[^"'`<>\n])*%3c){9}/i,
    hint: "long percent-escaped markup",
  },
  {
    // Longer than the hidden email links ordinary pages write this way.
    pattern: /String\.fromCharCode\s*\(\s*(?:\d+\s*,\s*){200}/,
    hint: "long list of character codes",
  },
  {
    pattern: /(?:\\x[0-9a-fA-F]{2}){40,}/,
    hint: "long hex-escaped string",
  },
  {
    pattern: /["'][A-Za-z0-9+/=]{500,}["']/,
    hint: "very long base64-like blob",
  },
];

function extractObfuscationHints(html: string): string[] {
  const hints: string[] = [];
  for (const { pattern, hint } of OBFUSCATION_PATTERNS) {
    if (pattern.test(html)) {
      hints.push(hint);
      if (hints.length >= MAX_HINTS) {
        break;
      }
    }
  }
  return hints;
}

/**
 * A refresh's content as browsers read it: a time, then optionally a target
 * with or without "url=" before it. The target runs to the end, so a "url="
 * inside it ("0; https://a.example/?url=…") is part of it.
 */
const REFRESH = /^\s*[\d.]+(?:(?:\s*[;,]|\s)\s*(?:url\s*=\s*)?(.*))?$/is;

function extractMetaRefreshTarget(
  html: string,
  finalUrl: string,
): string | null {
  for (const { attributes } of readTags(html, "meta")) {
    if (attributes.get("http-equiv")?.toLowerCase() !== "refresh") continue;
    const refresh = REFRESH.exec(attributes.get("content") ?? "");
    // Browsers skip a refresh they can't read and take the next.
    if (!refresh) continue;

    const written = refresh[1] ?? "";
    const quoted = /^(["'])(.*?)(?:\1|$)/s.exec(written);
    const target = (quoted?.[2] ?? written).trim();
    // Only a time: the page reloads itself.
    if (!target) return null;

    try {
      const url = new URL(
        target,
        extractDocumentBaseUrl(html, new URL(finalUrl)),
      );
      return url.protocol === "http:" || url.protocol === "https:"
        ? url.toString()
        : null;
    } catch {
      continue;
    }
  }
  return null;
}

interface Tag {
  name: string;
  /** Where "<" stands. */
  index: number;
  /** Just past the ">" that closes the tag. */
  end: number;
  /** Names in lower case, values decoded. The first of a repeated name. */
  attributes: ReadonlyMap<string, string>;
}

/**
 * One attribute, as browsers split them: whitespace, "/" or the end of a
 * quoted value comes before a name. A quote that never closes is read to
 * the next space.
 */
const ATTRIBUTE =
  /[\s/]*([^\s/>][^\s/>=]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|["']?([^\s>]*)))?/y;

/**
 * The opening tags with one of these names (`"button|input"`), in order. A
 * ">" inside a quoted value doesn't end a tag, but the search goes on right
 * after it: an unclosed quote in a script must not hide the tags that
 * follow. Pages are adversarial, and such tags could each read to the end
 * of the page, so what they read past their first ">" has a limit.
 */
function readTags(html: string, names: string): Tag[] {
  const opening = new RegExp(`<(${names})(?=[\\s/>])`, "gi");
  const tags: Tag[] = [];
  let allowance = MAX_ATTRIBUTES_PAST_BRACKET;
  let open: RegExpExecArray | null;

  while ((open = opening.exec(html)) !== null) {
    const bracket = html.indexOf(">", opening.lastIndex);
    const attributes = new Map<string, string>();
    let end = opening.lastIndex;

    while (bracket < 0 || end <= bracket || allowance-- > 0) {
      ATTRIBUTE.lastIndex = end;
      const attribute = ATTRIBUTE.exec(html);
      if (!attribute) break;
      end = ATTRIBUTE.lastIndex;
      const name = attribute[1]!.toLowerCase();
      if (!attributes.has(name)) {
        attributes.set(
          name,
          decodeReferences(attribute[2] ?? attribute[3] ?? attribute[4] ?? ""),
        );
      }
    }

    tags.push({
      name: open[1]!.toLowerCase(),
      index: open.index,
      end: html.indexOf(">", end) + 1 || html.length,
      attributes,
    });
    if (bracket < 0) break;
    opening.lastIndex = bracket + 1;
  }

  return tags;
}

/**
 * The named references that matter here: the punctuation of a link, which
 * can hide where a form sends, and what titles commonly use. Any other
 * name stays as written.
 */
const NAMED_REFERENCES = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
  ["nbsp", "\u00a0"],
  ["Tab", "\t"],
  ["NewLine", "\n"],
  ["colon", ":"],
  ["sol", "/"],
  ["bsol", "\\"],
  ["period", "."],
  ["quest", "?"],
  ["equals", "="],
  ["num", "#"],
  ["percnt", "%"],
  ["commat", "@"],
  ["lowbar", "_"],
  ["semi", ";"],
  ["comma", ","],
  ["ndash", "–"],
  ["mdash", "—"],
  ["lsquo", "‘"],
  ["rsquo", "’"],
  ["ldquo", "“"],
  ["rdquo", "”"],
  ["laquo", "«"],
  ["raquo", "»"],
  ["middot", "·"],
  ["bull", "•"],
  ["hellip", "…"],
  ["copy", "©"],
  ["reg", "®"],
  ["trade", "™"],
]);

/** HTML reads numbers 128 to 159 as Windows-1252: &#128; is the euro sign. */
const WINDOWS_1252 = new TextDecoder("windows-1252");

/** Character references as a browser decodes them, once. */
function decodeReferences(text: string): string {
  return text.replace(
    /&(?:#x([\da-f]+);?|#(\d+);?|([a-z]+);)/gi,
    (reference, hex?: string, decimal?: string, name?: string) => {
      if (name) return NAMED_REFERENCES.get(name) ?? reference;
      const code = hex ? Number.parseInt(hex, 16) : Number(decimal);
      if (code >= 0x80 && code <= 0x9f) {
        return WINDOWS_1252.decode(Uint8Array.of(code));
      }
      const valid =
        code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
      return valid ? String.fromCodePoint(code) : "\ufffd";
    },
  );
}
