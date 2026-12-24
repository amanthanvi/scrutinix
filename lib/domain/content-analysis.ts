import { getRegistrableDomain } from "@/lib/domain/registrable-domain";
import type { PageContentFindings } from "@/lib/domain/types";

const MAX_TITLE_LENGTH = 200;
const MAX_FORM_HOSTS = 5;
const MAX_HINTS = 6;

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
  const title = rest.slice(0, end).replace(/\s+/g, " ").trim();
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
  const formPattern = /<form\b[^>]*>/gi;
  const closePattern = /<\/form\s*>/gi;
  let contentEnd = 0;
  let form: RegExpExecArray | null;

  while ((form = formPattern.exec(html)) !== null) {
    const action = extractAttribute(form[0], "action");
    const destinations = action?.trim() ? [action] : [];

    // Consecutive opening tags can share a close or the end of the capture.
    const contentStart = formPattern.lastIndex;
    if (contentEnd < contentStart) {
      closePattern.lastIndex = contentStart;
      contentEnd = closePattern.exec(html)?.index ?? html.length;
    }
    const formId = extractAttribute(form[0], "id");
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

// The displayed count includes partial inputs. Form ownership below
// requires a complete input with an exact type attribute.
function countPasswordInputs(html: string): number {
  let count = 0;
  for (const [tag] of html.matchAll(/<input\b[^>]*/gi)) {
    if (/type\s*=\s*["']?password/i.test(tag)) count += 1;
  }
  return count;
}

function extractPasswordInputs(html: string): FormControl[] {
  const inputs: FormControl[] = [];
  const inputPattern = /<input\b[^>]*>/gi;
  let input: RegExpExecArray | null;

  while ((input = inputPattern.exec(html)) !== null) {
    if (extractAttribute(input[0], "type")?.toLowerCase() === "password") {
      inputs.push({
        index: input.index,
        ownerId: extractAttribute(input[0], "form"),
      });
    }
  }

  return inputs;
}

function extractSubmitControls(html: string): SubmitControl[] {
  const controls: SubmitControl[] = [];
  const controlPattern = /<(button|input)\b[^>]*>/gi;
  let control: RegExpExecArray | null;

  while ((control = controlPattern.exec(html)) !== null) {
    const tag = control[0];
    const tagName = control[1]?.toLowerCase();
    if (!tagName) {
      continue;
    }
    if (!isSubmitControl(tag, tagName) || hasAttribute(tag, "disabled")) {
      continue;
    }

    const formAction = extractAttribute(tag, "formaction")?.trim();
    if (!formAction) {
      continue;
    }

    controls.push({
      index: control.index,
      ownerId: extractAttribute(tag, "form"),
      formAction,
    });
  }

  return controls;
}

function isSubmitControl(tag: string, tagName: string): boolean {
  const type = extractAttribute(tag, "type")?.toLowerCase();
  if (tagName === "input") {
    return type === "submit" || type === "image";
  }

  if (type === "submit") {
    return true;
  }
  if (type === "button" || type === "reset") {
    return false;
  }
  return !hasAttribute(tag, "command") && !hasAttribute(tag, "commandfor");
}

function extractDocumentBaseUrl(html: string, fallbackUrl: URL): URL {
  const basePattern = /<base\b[^>]*>/gi;
  let base: RegExpExecArray | null;

  while ((base = basePattern.exec(html)) !== null) {
    const href = extractAttribute(base[0], "href");
    if (href === null) {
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
  const iframePattern = /<iframe\b[^>]*>/gi;
  let count = 0;
  let match: RegExpExecArray | null;

  while ((match = iframePattern.exec(html)) !== null) {
    const tag = match[0];
    if (
      /display\s*:\s*none/i.test(tag) ||
      /visibility\s*:\s*hidden/i.test(tag) ||
      /\b(?:width|height)\s*=\s*["']?0(?:px)?["'\s>]/i.test(tag)
    ) {
      count += 1;
    }
  }

  return count;
}

const OBFUSCATION_PATTERNS: Array<{ pattern: RegExp; hint: string }> = [
  { pattern: /\beval\s*\(/, hint: "eval() call" },
  { pattern: /\bunescape\s*\(/, hint: "unescape() call" },
  { pattern: /\batob\s*\(/, hint: "atob() base64 decoding" },
  { pattern: /String\.fromCharCode/, hint: "String.fromCharCode decoding" },
  {
    pattern: /document\.write\s*\(\s*(?:unescape|atob|String\.fromCharCode)/,
    hint: "document.write of decoded content",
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

function extractMetaRefreshTarget(
  html: string,
  finalUrl: string,
): string | null {
  const meta = html
    .match(/<meta\b[^>]*>/gi)
    ?.find((tag) => /http-equiv\s*=\s*["']?refresh/i.test(tag));
  if (!meta) {
    return null;
  }

  const content = extractAttribute(meta, "content");
  const urlPart = content ? /url\s*=\s*['"]?([^'">\s]+)/i.exec(content) : null;
  if (!urlPart?.[1]) {
    return null;
  }

  try {
    const pageUrl = new URL(finalUrl);
    const documentBaseUrl = extractDocumentBaseUrl(html, pageUrl);
    const target = new URL(urlPart[1], documentBaseUrl);
    if (target.protocol !== "http:" && target.protocol !== "https:") {
      return null;
    }
    return target.toString();
  } catch {
    return null;
  }
}

function extractAttribute(tag: string, name: string): string | null {
  const pattern = new RegExp(
    `(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`,
    "i",
  );
  const match = pattern.exec(tag);
  return match?.[1] ?? match?.[2] ?? match?.[3] ?? null;
}

function hasAttribute(tag: string, name: string): boolean {
  return new RegExp(`(?:^|\\s)${name}(?=\\s|=|/?>)`, "i").test(tag);
}
