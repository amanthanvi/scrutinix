import { normalizeUrlInput } from "@/lib/domain/url";

/**
 * Ways a link reaches Scrutinix from outside the page: the installed app's
 * share target (`POST /share`, `app/share/route.ts`) and plain `/?url=`
 * links (bookmarklets, the iOS Shortcut, anyone's page). Every one of them
 * does the same thing: it fills in the Single field and waits for the
 * person to tap Analyze. Nothing starts a scan on its own.
 */

/** The query parameter that prefills the Single field. */
export const PREFILL_PARAM = "url";

/**
 * The flag (`/?nolink=1`) the share target adds when what was shared held
 * no link it could fill in, so the page can say so in one quiet line. It
 * carries nothing from the shared text.
 */
export const NO_LINK_PARAM = "nolink";

/**
 * What the page says on `NO_LINK_PARAM`, true whatever reached `/share`
 * without a link to fill in: none at all, a first link that can't be
 * checked, or a body over the limit.
 */
export const NO_LINK_NOTE =
  "We didn't find a link to check in what you shared.";

/** The share-target fields, in the order a link is looked for in them. */
export interface SharedFields {
  url?: string | null;
  text?: string | null;
  title?: string | null;
}

/**
 * Chinese and Japanese punctuation, full-width ASCII marks included: 、。「」
 * 【】（），！. No space follows these, so each one ends a link in prose.
 */
const CJK_MARKS =
  "\\u3001-\\u3003\\u3008-\\u3011\\u3014-\\u301f\\uff01\\uff02\\uff07-\\uff09\\uff0c\\uff0e\\uff1a\\uff1b\\uff1f\\uff3b\\uff3d\\uff5b\\uff5d\\uff5f-\\uff64";
/**
 * The site in a link. Browsers read an ideographic full stop there as a dot
 * (https://bit。ly/x opens bit.ly), so one before a Latin letter or digit,
 * or before a name that a plain dot continues (例子。公司.cn), stays in:
 * cutting the link at it would name another site. Before other text it ends
 * a sentence.
 */
const LINK_SITE = `https?://(?:[^\\s<>"\`/?#${CJK_MARKS}]|[。．｡](?=[a-z\\d]|[^\\x00-\\x7f\\s${CJK_MARKS}]+\\.[a-z\\d]))+`;
/** A link written into prose. `'` is a valid URL character, so it stays in. */
const LINK_PATTERN = new RegExp(
  `${LINK_SITE}(?:[/?#][^\\s<>"\`${CJK_MARKS}]*)?`,
  "i",
);
/** A whole field that is nothing but one link. */
const STANDALONE_LINK = new RegExp(`^${LINK_SITE}(?:[/?#]\\S*)?$`, "i");
const TRAILING_PUNCTUATION = new Set(".,;:!?'\"»”’");
type Closer = ")" | "]" | "}";
const OPENERS: Record<string, Closer> = { "(": ")", "[": "]", "{": "}" };

function isCloser(char: string | undefined): char is Closer {
  return char === ")" || char === "]" || char === "}";
}

/**
 * A link as it ends inside prose: drop sentence punctuation and unpaired
 * closers (`(https://a.example/x)` loses its `)`, `…/Mercury_(planet)`
 * keeps it). Only for links found in prose: a link that is the whole
 * field is taken as written, since `!`, `'`, `)` or `」` may end a real path.
 * Linear: the closers each kind has spare are counted once, and trimming
 * one spends one (a link is up to 16 KiB of shared text, all of it `)`).
 */
function trimLinkEnd(link: string): string {
  const unpaired: Record<Closer, number> = { ")": 0, "]": 0, "}": 0 };
  for (const char of link) {
    if (isCloser(char)) unpaired[char] += 1;
    else if (char in OPENERS) unpaired[OPENERS[char]!] -= 1;
  }
  let end = link.length;
  while (end > 0) {
    const last = link[end - 1]!;
    if (TRAILING_PUNCTUATION.has(last)) {
      end -= 1;
    } else if (isCloser(last) && unpaired[last] > 0) {
      unpaired[last] -= 1;
      end -= 1;
    } else {
      break;
    }
  }
  return link.slice(0, end);
}

/**
 * The link one share-target field holds, as written, or null when it holds
 * none. `url` is a structured field: its whole value is the link. `text`
 * and `title` are prose unless they are one link and nothing else, which
 * is how Android often shares a page.
 */
function linkInField(
  value: string | null | undefined,
  structured: boolean,
): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  if (structured) return /^https?:/i.test(trimmed) ? trimmed : null;
  if (STANDALONE_LINK.test(trimmed)) return trimmed;
  const match = trimmed.match(LINK_PATTERN);
  return match ? trimLinkEnd(match[0]) : null;
}

/**
 * A paste may be an entire message. Only replace prose if there is
 * exactly one explicit link. Lists, ambiguous messages and literal URLs
 * stay with the editor. Keep fragments for the local preview.
 */
export function linkFromMessage(text: string): string | null {
  if (text.length > 16_384 || STANDALONE_LINK.test(text.trim())) return null;
  // A list of addresses, including bare hosts, still belongs in Batch.
  // Only treat multiple lines as prose when a line contains a sentence.
  if (
    /[\r\n]/.test(text) &&
    !text.split(/[\r\n]/).some((line) => /\S[ \t]+\S/.test(line))
  )
    return null;
  const link = linkInField(text, false);
  if (
    !link ||
    link === text.trim() ||
    text.match(/https?:\/\//gi)?.length !== 1
  )
    return null;
  const rest = text.replace(link, "");
  if (/(?:^|[\s<(])(?:[\w-]+\.)+[a-z]{2,}(?=[\s/:),.!?]|$)/i.test(rest))
    return null;
  return normalizeUrlInput(link).ok ? link : null;
}

/**
 * The first http(s) link in what another app shared, normalized centrally
 * (`normalizeUrlInput`), or null. Android usually leaves `url` empty and
 * puts the link inside `text` ("Look at this https://…"), occasionally in
 * `title`. A first link that can't be checked (a private or local host)
 * yields null rather than a later one, so the person never sees a link
 * they didn't mean.
 */
export function extractSharedLink(fields: SharedFields): string | null {
  for (const [value, structured] of [
    [fields.url, true],
    [fields.text, false],
    [fields.title, false],
  ] as const) {
    const link = linkInField(value, structured);
    if (!link) continue;
    const normalized = normalizeUrlInput(link);
    return normalized.ok ? normalized.value.normalizedUrl : null;
  }
  return null;
}

/**
 * The link `?url=` prefills, normalized, or null when it is absent or not
 * checkable (which says nothing). It never starts a scan.
 */
export function resolvePrefill(
  param: string | null | undefined,
): string | null {
  if (!param) return null;
  const normalized = normalizeUrlInput(param);
  return normalized.ok ? normalized.value.normalizedUrl : null;
}
