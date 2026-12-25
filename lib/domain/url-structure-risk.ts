import { isIP } from "node:net";
import { domainToUnicode } from "node:url";

import { IMPERSONATED_BRANDS } from "@/lib/domain/impersonated-brands";
import {
  getRegistrableLabel,
  getRegistrableDomain,
} from "@/lib/domain/registrable-domain";
import { bareHostname, normalizeUrlInput } from "@/lib/domain/url";

export interface UrlStructureRisk {
  /** Added to the lexical ensemble score before label thresholds (0–1 scale). */
  scoreDelta: number;
  reasons: string[];
}

/**
 * A script file's extension, at the end of its name: not the start of a
 * longer word (".shtml", "contoso.sharepoint.com") or of another extension
 * ("messages.pl.js"). ".sh4" is the SuperH build many malware links name.
 */
const SCRIPT_EXTENSION = /\.(?:sh4?|bash|py[cwz]?|pl|ps1)(?![\w-]|\.\w)/g;

/**
 * The site of a link, or of an email address, carried inside a link: .sh,
 * .py and .pl are also country endings (redirect_uri=https://allegro.pl/).
 * A bare name (?file=setup.pl, ?domain=allegro.pl) could be either, so it
 * still counts as a file.
 */
const CARRIED_SITE = /(?:https?:\/+|=(?:\/\/|[^\s&/?#]*@))[^\s&/?#]*/g;

/** Every Google search site: https://www.google.com/supported_domains */
const GOOGLE_ENDINGS =
  "com ad ae com.af com.ag al am co.ao com.ar as at com.au az ba com.bd be " +
  "bf bg com.bh bi bj com.bn com.bo com.br bs bt co.bw by com.bz ca cd cf " +
  "cg ch ci co.ck cl cm cn com.co co.cr com.cu cv com.cy cz de dj dk dm " +
  "com.do dz com.ec ee com.eg es com.et fi com.fj fm fr ga ge gg com.gh " +
  "com.gi gl gm gr com.gt gy com.hk hn hr ht hu co.id ie co.il im co.in iq " +
  "is it je com.jm jo co.jp co.ke com.kh ki kg co.kr com.kw kz la com.lb li " +
  "lk co.ls lt lu lv com.ly co.ma md me mg mk ml com.mm mn com.mt mu mv mw " +
  "com.mx com.my co.mz com.na com.ng com.ni ne nl no com.np nr nu co.nz " +
  "com.om com.pa com.pe com.pg com.ph com.pk pl pn com.pr ps pt com.py " +
  "com.qa ro ru rw com.sa com.sb sc se com.sg sh si sk com.sl sn so sm sr " +
  "st com.sv td tg co.th com.tj tl tm tn to com.tr tt com.tw co.tz com.ua " +
  "co.ug co.uk com.uy co.uz com.vc co.ve co.vi com.vn vu ws rs co.za co.zm " +
  "co.zw cat";

/** Amazon's own stores. */
const AMAZON_ENDINGS =
  "ae ca cn co.jp co.uk co.za com com.au com.be com.br com.mx com.tr de eg " +
  "es fr ie in it nl pl sa se sg";

/**
 * Known registrable domains controlled by the IMPERSONATED_BRANDS. Exemptions must
 * match the full PSL-aware registrable domain: a matching label on another TLD
 * or private hosting suffix is still an impersonation signal. live.com,
 * office.com and cloud.microsoft are where Microsoft runs Outlook.
 */
const OFFICIAL_BRAND_DOMAINS = new Set([
  ...GOOGLE_ENDINGS.split(" ").map((ending) => `google.${ending}`),
  ...AMAZON_ENDINGS.split(" ").map((ending) => `amazon.${ending}`),
  "adobe.com",
  "airbnb.com",
  "americanexpress.com",
  "apple.com",
  "apple.com.cn",
  "bankofamerica.com",
  "barclays.co.uk",
  "barclays.com",
  "binance.com",
  "bitwarden.com",
  "blockchain.com",
  "booking.com",
  "chase.com",
  "citibank.com",
  "cloud.microsoft",
  "coinbase.com",
  "discord.com",
  "discord.gg",
  "dropbox.com",
  "facebook.com",
  "fedex.com",
  "github.com",
  "gmail.com",
  "hsbc.co.uk",
  "hsbc.com",
  "icloud.com",
  "instagram.com",
  "linkedin.com",
  "live.com",
  "metamask.io",
  "microsoft.com",
  "netflix.com",
  "office.com",
  "office365.com",
  "outlook.com",
  "paypal.co.uk",
  "paypal.com",
  "paypal.me",
  "roblox.com",
  "santander.co.uk",
  "santander.com",
  "spotify.com",
  "steam.com",
  "telegram.org",
  "twitter.com",
  "walmart.com",
  "wellsfargo.com",
  "whatsapp.com",
  "yahoo.co.jp",
  "yahoo.com",
]);

const MIN_EDIT_DISTANCE_BRAND_LENGTH = 5;

/**
 * Words of their own that happen to sit one letter from a brand (mail.com
 * and gmail, stream and steam), so not typos of it. Named one by one: a
 * length rule would also clear gmal.com, yaho.com and aple.com.
 */
const ORDINARY_WORDS = new Set([
  "ample",
  "apply",
  "case",
  "cloud",
  "cooking",
  "email",
  "finance",
  "looking",
  "mail",
  "phase",
  "stem",
  "stream",
  "team",
]);

/**
 * Structural URL signals (non-default ports, script-like paths) used by lexical
 * heuristics so they stay aligned with a single definition.
 */
export function getUrlStructureRisk(url: string): UrlStructureRisk {
  const parsed = normalizeUrlInput(url);
  if (!parsed.ok) {
    return { scoreDelta: 0, reasons: [] };
  }

  const u = new URL(parsed.value.normalizedUrl);
  const hostname = bareHostname(u).toLowerCase().replace(/\.$/, "");
  /** The hostname stays out: .pl, .py and .sh are ccTLDs. */
  const named = decodeFully(`${u.pathname}${u.search}`)
    .toLowerCase()
    .replace(CARRIED_SITE, " ");

  let scoreDelta = 0;
  const reasons: string[] = [];

  const scriptMatches = [...new Set(named.match(SCRIPT_EXTENSION))];
  if (scriptMatches.length > 0) {
    scoreDelta += Math.min(0.24, 0.12 + scriptMatches.length * 0.06);
    reasons.push(
      `The URL references script or shell content such as ${scriptMatches.slice(0, 3).join(", ")}.`,
    );
  }

  const literalIp = isIP(hostname);
  const explicitPort = u.port !== "";

  if (u.protocol === "https:" && explicitPort && u.port !== "443") {
    let bump = 0.18;
    if (literalIp) bump += 0.08;
    scoreDelta += bump;
    reasons.push(
      `The URL uses a non-standard HTTPS port (${u.port}), which is uncommon for typical web services.`,
    );
  } else if (u.protocol === "http:" && explicitPort && u.port !== "80") {
    let bump = 0.12;
    if (literalIp) bump += 0.06;
    scoreDelta += bump;
    reasons.push(
      `The URL uses a non-standard HTTP port (${u.port}), which is uncommon for typical web services.`,
    );
  }

  if (!literalIp) {
    const homoglyph = detectHomoglyphRisk(hostname);
    if (homoglyph) {
      scoreDelta += 0.2;
      reasons.push(homoglyph);
    }

    const typosquat = detectTyposquatRisk(hostname);
    if (typosquat) {
      scoreDelta += 0.22;
      reasons.push(typosquat);
    }
  }

  return { scoreDelta, reasons };
}

/** A link carried inside a link can be percent-encoded more than once. */
function decodeFully(text: string): string {
  let decoded = text;
  for (let pass = 0; pass < 3; pass += 1) {
    try {
      decoded = decodeURIComponent(decoded);
    } catch {
      break;
    }
  }
  return decoded;
}

/**
 * Flags internationalized hostnames whose labels mix Latin with Cyrillic or
 * Greek letters, or consist entirely of Latin-lookalike Cyrillic - the two
 * dominant homograph-attack shapes. Legitimate fully non-Latin domains
 * (single script, non-confusable) are left alone.
 */
function detectHomoglyphRisk(hostname: string): string | null {
  if (!hostname.includes("xn--")) {
    return null;
  }

  let unicodeHost: string;
  try {
    unicodeHost = domainToUnicode(hostname);
  } catch {
    return null;
  }

  for (const label of unicodeHost.split(".")) {
    const hasLatin = /[a-z]/i.test(label);
    const hasCyrillic = /[Ѐ-ӿ]/.test(label);
    const hasGreek = /[Ͱ-Ͽ]/.test(label);

    if (hasLatin && (hasCyrillic || hasGreek)) {
      return `The hostname mixes Latin with lookalike characters from another alphabet ("${label}"), a common homograph-attack pattern.`;
    }

    // Entirely composed of Cyrillic letters that render like Latin ones.
    if (!hasLatin && hasCyrillic && /^[аеорсухіјѕ.-]+$/.test(label)) {
      return `The hostname is written entirely in Latin-lookalike characters ("${label}"), a common homograph-attack pattern.`;
    }
  }

  return null;
}

function detectTyposquatRisk(hostname: string): string | null {
  const registrableLabel = getRegistrableLabel(hostname);
  const registrable = getRegistrableDomain(hostname);
  // Only what the site's owner chose to put in front of it: "github" in
  // foo.github.io belongs to the host, "paypal" in paypal.com.evil.example
  // doesn't.
  const subdomainLabels = hostname
    .split(".")
    .slice(0, -registrable.split(".").length);

  // The brand's own domains (paypal.com, paypal.co.uk, www.paypal.com).
  if (OFFICIAL_BRAND_DOMAINS.has(registrable)) {
    return null;
  }

  for (const brand of IMPERSONATED_BRANDS) {
    // paypal.github.io / google.support - exact brand on another root. It
    // may still be the brand's own: the list above can't hold every one.
    if (registrableLabel === brand) {
      return `The domain (${registrable}) uses the exact name "${brand}", but it isn't one of that brand's domains that we know.`;
    }

    // paypal.com.evil.example - brand as a non-registrable hostname label.
    if (subdomainLabels.includes(brand)) {
      return `The hostname puts "${brand}" in front of a different domain (${registrable}).`;
    }

    // paypal-secure-login.example - brand with an affix in the registrable label.
    if (
      registrableLabel !== brand &&
      new RegExp(`(^|[-_])${brand}([-_]|$)`).test(registrableLabel)
    ) {
      return `The domain name attaches extra words to "${brand}" (${registrable}), a common impersonation pattern.`;
    }

    // paypa1.com / payapl.com - one edit away from the brand.
    if (
      brand.length >= MIN_EDIT_DISTANCE_BRAND_LENGTH &&
      registrableLabel !== brand &&
      !ORDINARY_WORDS.has(registrableLabel) &&
      Math.abs(registrableLabel.length - brand.length) <= 1 &&
      damerauLevenshteinAtMostOne(registrableLabel, brand)
    ) {
      return `The domain name (${registrable}) is one typo away from "${brand}".`;
    }
  }

  return null;
}

/** True when the strings are within Damerau-Levenshtein distance 1. */
function damerauLevenshteinAtMostOne(a: string, b: string): boolean {
  if (a === b) {
    return true;
  }

  if (a.length === b.length) {
    // One substitution, or one adjacent transposition.
    let firstDiff = -1;
    for (let i = 0; i < a.length; i += 1) {
      if (a[i] !== b[i]) {
        if (firstDiff === -1) {
          firstDiff = i;
        } else if (
          firstDiff === i - 1 &&
          a[firstDiff] === b[i] &&
          a[i] === b[firstDiff]
        ) {
          // Transposition: the rest must match exactly.
          return a.slice(i + 1) === b.slice(i + 1);
        } else {
          return false;
        }
      }
    }
    return firstDiff !== -1;
  }

  // One insertion/deletion.
  const [shorter, longer] = a.length < b.length ? [a, b] : ([b, a] as const);
  if (longer.length - shorter.length !== 1) {
    return false;
  }

  let i = 0;
  let j = 0;
  let skipped = false;
  while (i < shorter.length && j < longer.length) {
    if (shorter[i] === longer[j]) {
      i += 1;
      j += 1;
    } else if (!skipped) {
      skipped = true;
      j += 1;
    } else {
      return false;
    }
  }
  return true;
}
