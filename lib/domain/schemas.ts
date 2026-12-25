import * as z from "zod/mini";

import {
  MISSING_SIGNAL_DATA,
  signalNames,
  type SignalName,
} from "@/lib/domain/types";
import { severities } from "@/lib/domain/signal-severity";

/**
 * Single source of truth for every data shape that crosses a trust boundary:
 * the NDJSON stream, the shared result cache, IndexedDB history, and shared
 * snapshots. Types are inferred from these schemas (see lib/domain/types.ts),
 * so a field exists exactly once.
 *
 * A malformed leaf recovers with z.catch(schema, fallback). Required
 * envelope fields such as event types, ids and URLs reject outright.
 * Add optional evidence with z.catch(z.optional(schema), undefined)
 * so older cache entries, streams and history still parse.
 */

const clamp01 = (value: number) => Math.min(Math.max(value, 0), 1);
const clampScore = (value: number) => Math.min(Math.max(value, 0), 100);
const nonNegative = (value: number) => Math.max(0, value);

const tolerantString = (fallback = "") => z.catch(z.string(), fallback);
const nullableString = z.catch(z.nullable(z.string()), null);
const tolerantBoolean = (fallback = false) => z.catch(z.boolean(), fallback);
const finiteNumber = (fallback = 0) => z.catch(z.number(), fallback);
const nullableNumber = z.catch(z.nullable(z.number()), null);
const nonNegativeNumber = z.pipe(finiteNumber(), z.transform(nonNegative));
const optionalString = z.catch(z.optional(z.string()), undefined);
const optionalBoolean = z.catch(z.optional(z.boolean()), undefined);

const unknownArray = z.catch(z.array(z.unknown()), []);

const stringArray = z.pipe(
  unknownArray,
  z.transform((items) =>
    items.filter((item): item is string => typeof item === "string"),
  ),
);

/** Array that drops invalid items instead of rejecting the whole array. */
function lenientArray<Schema extends z.ZodMiniType>(item: Schema) {
  return z.pipe(
    unknownArray,
    z.transform((items) =>
      items.flatMap((candidate) => {
        const parsed = item.safeParse(candidate);
        return parsed.success ? [parsed.data as z.infer<Schema>] : [];
      }),
    ),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export const verdictSchema = z.enum([
  "safe",
  "suspicious",
  "malicious",
  "critical",
  // A dead/unreachable host: the absence of findings is not evidence of safety.
  "unknown",
  "error",
]);

export type Verdict = z.infer<typeof verdictSchema>;

const signalStatusSchema = z.catch(
  z.enum(["pending", "success", "error", "skipped"]),
  "pending",
);

export type SignalStatus = z.infer<typeof signalStatusSchema>;

export const classificationFindingSchema = z.object({
  label: z.catch(z.enum(["benign", "risky", "malicious"]), "benign"),
  score: z.pipe(finiteNumber(0), z.transform(clamp01)),
  reasons: stringArray,
  model: tolerantString("unknown"),
});

export type ClassificationFinding = z.infer<typeof classificationFindingSchema>;

export const virusTotalDataSchema = z.object({
  malicious: finiteNumber(0),
  suspicious: finiteNumber(0),
  harmless: finiteNumber(0),
  undetected: finiteNumber(0),
  timeout: finiteNumber(0),
  // A saved scan can contain dozens of engines. Sanitize the list in one
  // transform to avoid starting a separate Zod parse for each engine.
  results: z.pipe(
    unknownArray,
    z.transform((items) =>
      items.filter(isRecord).map(({ engine, category, result }) => ({
        engine: typeof engine === "string" ? engine : "Unknown engine",
        category: typeof category === "string" ? category : "unknown",
        result: typeof result === "string" ? result : null,
      })),
    ),
  ),
  permalink: tolerantString(""),
  /** ISO timestamp of the VT analysis this verdict is based on. */
  lastAnalysisDate: z.catch(z.optional(z.nullable(z.string())), undefined),
});

export type VirusTotalData = z.infer<typeof virusTotalDataSchema>;

const defaultLexicalFinding: ClassificationFinding = {
  label: "benign",
  score: 0,
  reasons: [],
  model: "lexical-heuristic",
};

export const mlSignalDataSchema = z.pipe(
  // Legacy alias: results stored before the local-model migration used
  // `hostedModel`; keep old history entries and cached results loading.
  z.transform((value: unknown) => {
    if (isRecord(value) && value.transformerModel === undefined) {
      const { hostedModel, ...rest } = value;
      if (hostedModel !== undefined) {
        return { ...rest, transformerModel: hostedModel };
      }
    }
    return value;
  }),
  z.pipe(
    z.object({
      transformerModel: z.catch(z.nullable(classificationFindingSchema), null),
      lexicalModel: z.catch(classificationFindingSchema, defaultLexicalFinding),
      consensusLabel: z.catch(
        z.nullable(z.enum(["benign", "risky", "malicious"])),
        null,
      ),
      consensusScore: z.pipe(finiteNumber(0), z.transform(clamp01)),
      reasons: stringArray,
      warnings: stringArray,
    }),
    z.transform((value) => ({
      ...value,
      consensusLabel: value.consensusLabel ?? value.lexicalModel.label,
    })),
  ),
);

export type MLSignalData = z.infer<typeof mlSignalDataSchema>;

export const googleSafeBrowsingDataSchema = z.object({
  checkedAt: tolerantString(""),
  matches: lenientArray(
    z.object({
      threatType: tolerantString("UNKNOWN"),
      platformType: tolerantString("ANY_PLATFORM"),
      threatEntryType: tolerantString("URL"),
    }),
  ),
});

export type GoogleSafeBrowsingData = z.infer<
  typeof googleSafeBrowsingDataSchema
>;

export const threatFeedsDataSchema = z.object({
  checkedAt: tolerantString(""),
  // Items with an unknown feed are dropped rather than coerced.
  matches: lenientArray(
    z.object({
      feed: z.enum([
        "urlhaus",
        "openphish",
        "threatfox",
        "spamhaus-dbl",
        "surbl",
      ]),
      matchedUrl: tolerantString(""),
      /**
       * A lowercase clause that completes a sentence starting with the
       * feed's display name, e.g. "lists this link as phishing". Never
       * repeat the feed name here; `lib/domain/feed-copy.ts` adds it and
       * also tolerates older free-form strings.
       */
      detail: tolerantString("listed"),
      confidence: z.catch(z.enum(["medium", "high"]), "medium"),
      /** "url" = exact listing, "host" = hostname-level listing. */
      matchType: z.catch(z.optional(z.enum(["url", "host"])), undefined),
      /** Host-level only because a different URL on the host is listed. */
      listedElsewhereOnHost: optionalBoolean,
      /**
       * ISO time the feed first listed this entry (URLhaus `date_added`,
       * ThreatFox `first_seen`). Unset for feeds that publish no dates
       * (OpenPhish, the DNSBLs). Evidence only: never scored.
       */
      listedAt: z.catch(z.optional(z.iso.datetime()), undefined),
    }),
  ),
  /** Informational notes (e.g. URLhaus responded but this exact URL is not listed). */
  observations: stringArray,
  warnings: stringArray,
  /** Host-level listings were set aside because the host is a shared platform. */
  sharedPlatformListingsIgnored: optionalBoolean,
});

export type ThreatFeedsData = z.infer<typeof threatFeedsDataSchema>;

export const sslDataSchema = z.object({
  protocol: nullableString,
  available: tolerantBoolean(false),
  validationState: z.catch(
    z.enum(["trusted", "warning", "untrusted", "invalid", "unavailable"]),
    "unavailable",
  ),
  authorized: tolerantBoolean(false),
  authorizationError: nullableString,
  issuer: nullableString,
  subject: nullableString,
  validFrom: nullableString,
  validTo: nullableString,
  daysRemaining: nullableNumber,
  selfSigned: tolerantBoolean(false),
  fingerprint256: nullableString,
  observations: stringArray,
  /**
   * The probe failed for a reason we don't recognise (not a timeout, a
   * refusal, or a known TLS error). Lost coverage: the result is partial,
   * so it shows its reference and is never cached.
   */
  probeFailed: optionalBoolean,
  /**
   * A plain-HTTP link whose redirects never reach HTTPS: no certificate is
   * in its path. An answer, not lost coverage; the cell reads "didn't
   * apply".
   */
  noHttps: optionalBoolean,
  /**
   * An invalid or untrusted certificate's problem in plain words, set by
   * the probe (`describeCertificateProblem`, timeless): what the row and
   * the Summary say, so the browser never maps verification codes itself.
   */
  problem: optionalString,
  /**
   * The registered domain the certificate was read from when it isn't the
   * link's own: an http:// link that moves to HTTPS on another site. Its
   * age is never paired with the link's domain age.
   */
  otherSite: optionalString,
});

export type SSLData = z.infer<typeof sslDataSchema>;

export const whoisDataSchema = z.object({
  subjectType: z.catch(z.enum(["domain", "network"]), "domain"),
  available: tolerantBoolean(false),
  registrar: nullableString,
  registeredAt: nullableString,
  updatedAt: nullableString,
  expiresAt: nullableString,
  ageDays: nullableNumber,
  country: nullableString,
  handle: nullableString,
  rdapUrl: tolerantString(""),
  /** Registered domain the record describes, when the scan was a deeper subdomain. */
  subdomainOf: optionalString,
  /** Path-tenanted platform: the registration describes the platform, not the publisher. */
  sharedPlatform: optionalBoolean,
  observations: stringArray,
});

export type WhoisData = z.infer<typeof whoisDataSchema>;

/**
 * The network that announces the address the DNS signal resolved (Team
 * Cymru IP-to-ASN). `asn: null` means the lookup answered that no network
 * routes the address. `registeredCountry` is registry data about the
 * network, never where the server is: word it "registered in". Evidence
 * only: never scored.
 *
 * `asn` has no fallback: a missing or invalid one fails the whole object,
 * so the DNS schema drops `hosting` instead of reading corruption as "no
 * network routes this". AS0 never originates a route (RFC 7607).
 */
export const hostingNetworkSchema = z.object({
  ip: z.string(),
  asn: z.nullable(z.int().check(z.gte(1), z.lte(4_294_967_295))),
  asName: nullableString,
  prefix: nullableString,
  registeredCountry: nullableString,
});

export type HostingNetwork = z.infer<typeof hostingNetworkSchema>;

export const dnsDataSchema = z.object({
  subjectType: z.catch(z.enum(["hostname", "ip"]), "hostname"),
  addresses: stringArray,
  cnames: stringArray,
  mx: stringArray,
  txt: stringArray,
  nameservers: stringArray,
  reverseHostnames: stringArray,
  anomalies: stringArray,
  observations: stringArray,
  /**
   * Record types ("MX", "PTR") whose lookup got no answer, so an empty list
   * is not "none". Unset when all answered.
   */
  unanswered: z.catch(z.optional(stringArray), undefined),
  /**
   * Lost coverage: set only when an A or AAAA lookup got no answer and no
   * address was found, so the name's address is unknown.
   */
  warnings: z.catch(z.optional(stringArray), undefined),
  /** Unset when the lookup failed or timed out, or for results saved before it existed. */
  hosting: z.catch(z.optional(hostingNetworkSchema), undefined),
});

export type DNSData = z.infer<typeof dnsDataSchema>;

export const pageContentFindingsSchema = z.object({
  title: nullableString,
  crossOriginFormHosts: stringArray,
  crossOriginPasswordFormHosts: z.catch(z.optional(stringArray), undefined),
  passwordInputCount: nonNegativeNumber,
  iframeCount: nonNegativeNumber,
  hiddenIframeCount: nonNegativeNumber,
  obfuscationHints: stringArray,
  metaRefreshTarget: nullableString,
});

export type PageContentFindings = z.infer<typeof pageContentFindingsSchema>;

export const redirectDataSchema = z.object({
  finalUrl: tolerantString(""),
  totalHops: nonNegativeNumber,
  httpsUpgraded: tolerantBoolean(false),
  reachable: tolerantBoolean(false),
  terminalStatus: nullableNumber,
  terminalError: nullableString,
  hops: lenientArray(
    z.object({
      url: tolerantString(""),
      status: finiteNumber(0),
      location: optionalString,
    }),
  ),
  observations: stringArray,
  /** Lightweight analysis of the terminal page's HTML, when captured. */
  content: z.catch(
    z.optional(z.nullable(pageContentFindingsSchema)),
    undefined,
  ),
});

export type RedirectData = z.infer<typeof redirectDataSchema>;

export const signalPayloadSchemas = {
  virusTotal: virusTotalDataSchema,
  mlEnsemble: mlSignalDataSchema,
  googleSafeBrowsing: googleSafeBrowsingDataSchema,
  threatFeeds: threatFeedsDataSchema,
  ssl: sslDataSchema,
  whois: whoisDataSchema,
  dns: dnsDataSchema,
  redirectChain: redirectDataSchema,
} as const;

export type SignalPayloadMap = {
  [K in SignalName]: z.infer<(typeof signalPayloadSchemas)[K]>;
};

export interface SignalResult<T> {
  status: SignalStatus;
  data: T | null;
  error: string | null;
  durationMs: number;
}

export type SignalResults = {
  [K in SignalName]: SignalResult<SignalPayloadMap[K]>;
};

function parseSignalResult<K extends SignalName>(
  name: K,
  value: unknown,
): SignalResult<SignalPayloadMap[K]> {
  if (!isRecord(value)) {
    return {
      status: "error",
      data: null,
      error: MISSING_SIGNAL_DATA,
      durationMs: 0,
    };
  }

  const status = signalStatusSchema.parse(value.status);
  const durationMs = nonNegativeNumber.parse(value.durationMs);
  const error = nullableString.parse(value.error);

  if (status !== "success") {
    return { status, data: null, error, durationMs };
  }

  const data = signalPayloadSchemas[name].safeParse(value.data);
  if (!data.success) {
    return {
      status: "error",
      data: null,
      error: error ?? MISSING_SIGNAL_DATA,
      durationMs,
    };
  }

  return {
    status: "success",
    data: data.data as SignalPayloadMap[K],
    error,
    durationMs,
  };
}

const recordSchema = z.record(z.string(), z.unknown());
const signalResultsSchema = z.pipe(
  recordSchema,
  z.transform((record): SignalResults => {
    const results = {} as Record<SignalName, SignalResult<unknown>>;
    for (const name of signalNames) {
      results[name] = parseSignalResult(name, record[name]);
    }
    return results as SignalResults;
  }),
);

export const threatInfoSchema = z.object({
  verdict: z.catch(verdictSchema, "error"),
  confidence: z.pipe(finiteNumber(0), z.transform(clamp01)),
  confidenceLabel: z.catch(z.enum(["low", "moderate", "high"]), "low"),
  confidenceReasons: stringArray,
  hasPositiveEvidence: tolerantBoolean(false),
  /**
   * Checks that added score to the verdict, in signal order. Absent on
   * results stored before it existed: history loading re-derives it with
   * the verdict engine (`withScoredSignals`), and cached results re-derive
   * their whole assessment on read.
   */
  scoredSignals: z.catch(z.optional(z.array(z.enum(signalNames))), undefined),
  score: z.pipe(finiteNumber(0), z.transform(clampScore)),
  summary: tolerantString(""),
  categories: stringArray,
  reasons: stringArray,
  recommendations: stringArray,
  limitations: stringArray,
});

export type ThreatInfo = z.infer<typeof threatInfoSchema>;

export interface ScanMetadata {
  scanId: string;
  startedAt: string;
  completedAt: string;
  /**
   * When the providers actually ran. Equal to `completedAt` on a fresh
   * scan; a cache hit keeps the original time, so a signed share never
   * claims fresher evidence than it has. Optional for in-memory records;
   * the sanitizer defaults older records to their own `completedAt`.
   */
  checkedAt?: string;
  cacheHit: boolean;
  partialFailure: boolean;
  signalCount: number;
  durationMs: number;
}

const scanMetadataSchema = z.object({
  scanId: tolerantString(),
  startedAt: optionalString,
  completedAt: optionalString,
  checkedAt: optionalString,
  cacheHit: tolerantBoolean(),
  partialFailure: tolerantBoolean(),
  signalCount: z.pipe(
    finiteNumber(signalNames.length),
    z.transform(nonNegative),
  ),
  durationMs: nonNegativeNumber,
});

/** Longest `?shared=` payload accepted anywhere (page, image, history). */
export const SHARED_PAYLOAD_MAX_LENGTH = 12_000;

/** base64url of an HMAC-SHA256 digest: 32 bytes, 43 characters, no padding. */
export const SHARE_SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/**
 * The share link the server issued with a result: the canonical snapshot
 * payload and, when a signing secret is configured, its HMAC. Absent on
 * results from before signing and on anything the sanitizer rejects.
 */
export const resultShareSchema = z.object({
  payload: z
    .string()
    .check(z.minLength(1), z.maxLength(SHARED_PAYLOAD_MAX_LENGTH)),
  sig: z.catch(
    z.optional(z.string().check(z.regex(SHARE_SIGNATURE_PATTERN))),
    undefined,
  ),
});

export type ResultShare = z.infer<typeof resultShareSchema>;

export interface AnalysisResult {
  id: string;
  url: string;
  verdict: Verdict;
  signals: SignalResults;
  threatInfo: ThreatInfo | null;
  metadata: ScanMetadata;
  /** Server-issued share link parts; optional so older data still parses. */
  share?: ResultShare;
}

export type HistoryEntry = AnalysisResult & { savedAt: string };

// Date.parse alone can silently roll June 31 into July on some engines.
export const historyTimeSchema = z.catch(z.iso.datetime({ offset: true }), "");

// Construct the schema once. Only the fallback time changes between rows.
const analysisRecordSchema = z.object({
  id: tolerantString(),
  url: z.string().check(z.trim(), z.minLength(1)),
  verdict: z.catch(z.optional(verdictSchema), undefined),
  signals: signalResultsSchema,
  threatInfo: z.catch(z.nullable(threatInfoSchema), null),
  metadata: z.pipe(recordSchema, scanMetadataSchema),
  share: z.catch(z.optional(resultShareSchema), undefined),
});

export function parseAnalysisResult(
  value: unknown,
  fallbackTimestamp = new Date().toISOString(),
): AnalysisResult | null {
  const parsed = analysisRecordSchema.safeParse(value);
  if (!parsed.success) return null;

  const { id, url, verdict, signals, metadata, threatInfo, share } =
    parsed.data;
  const scanId = id.trim() || metadata.scanId;
  if (!scanId.trim()) return null;
  const completedAt = metadata.completedAt ?? fallbackTimestamp;
  return {
    id: scanId,
    url,
    verdict: verdict ?? threatInfo?.verdict ?? "error",
    signals,
    threatInfo,
    metadata: {
      ...metadata,
      startedAt: metadata.startedAt ?? completedAt,
      completedAt,
      checkedAt: metadata.checkedAt ?? completedAt,
    },
    ...(share ? { share } : {}),
  };
}

/**
 * Client-visible error. `message` is either intentional PublicError copy or
 * a generic summary plus `Reference: <id>`. It must not carry exception text.
 */
export interface ApiError {
  code: string;
  message: string;
  retryable: boolean;
}

const apiErrorSchema = z.object({
  code: tolerantString("unexpected_error"),
  message: optionalString,
  retryable: tolerantBoolean(),
});

export function parseApiError(
  value: unknown,
  fallbackMessage: string,
): ApiError {
  const error = apiErrorSchema.parse(isRecord(value) ? value : {});
  return { ...error, message: error.message ?? fallbackMessage };
}

// Shaped events and their TypeScript types come from the same definitions.
// Reject malformed completions, but keep the valid rows of a batch.
const completedResult = z.pipe(
  z.unknown(),
  z.transform((value, ctx) => {
    const result = parseAnalysisResult(value);
    if (result) return result;
    ctx.issues.push({
      code: "custom",
      input: value,
      message: "Scan completion result is invalid.",
    });
    return z.NEVER;
  }),
);

const eventError = (fallback: string) =>
  z.pipe(
    z.optional(z.unknown()),
    z.transform((value) => parseApiError(value, fallback)),
  );

export const analyzeEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("scan_started"),
    scanId: z.string().check(z.minLength(1)),
    url: z.string().check(z.minLength(1)),
    cached: tolerantBoolean(),
    startedAt: z.string().check(z.minLength(1)),
  }),
  z.pipe(
    z.object({
      type: z.literal("signal_result"),
      name: z.enum(signalNames),
      result: z.optional(z.unknown()),
    }),
    z.transform((event) => ({
      ...event,
      result: parseSignalResult(event.name, event.result),
    })),
  ),
  z.object({
    type: z.literal("scan_complete"),
    result: completedResult,
  }),
  z.object({
    type: z.literal("scan_error"),
    error: eventError("The scan failed."),
  }),
]);

export type AnalyzeEvent = z.infer<typeof analyzeEventSchema>;

export const batchEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("batch_started"),
    total: nonNegativeNumber,
    startedAt: z.string().check(z.minLength(1)),
  }),
  z.object({
    type: z.literal("url_started"),
    index: nonNegativeNumber,
    url: z.string().check(z.minLength(1)),
  }),
  z.pipe(
    z.object({
      type: z.literal("url_complete"),
      // An invalid position must never replace the first result.
      index: z.int().check(z.gte(0)),
      url: optionalString,
      result: completedResult,
    }),
    z.transform((event) => ({
      ...event,
      url: event.url ?? event.result.url,
    })),
  ),
  z.object({
    type: z.literal("batch_complete"),
    // Preserve positions when reading older responses. Removing one bad
    // row would shift every later result onto a different input.
    results: z.pipe(
      unknownArray,
      z.transform((rows) => rows.map((row) => parseAnalysisResult(row))),
    ),
  }),
  z.object({
    type: z.literal("batch_error"),
    error: eventError("The batch scan failed."),
  }),
]);

export type ParsedBatchEvent = z.infer<typeof batchEventSchema>;
// Only the reader needs placeholders. The server always emits complete rows.
export type BatchEvent =
  | Exclude<ParsedBatchEvent, { type: "batch_complete" }>
  | { type: "batch_complete"; results: AnalysisResult[] };

/**
 * Shared snapshots ride in a URL query parameter, so unlike stored results
 * this gate is strict: wrong types or oversized fields reject outright.
 */
/**
 * The eight-cell signature: one per-signal severity in `signalNames` order.
 * Shared snapshots carry it so the shared view and its preview image can
 * draw the strip without the full signal payloads.
 */
export const signalSignatureSchema = z
  .array(z.enum(severities))
  .check(z.length(signalNames.length));

export type SignalSignature = z.infer<typeof signalSignatureSchema>;

/**
 * What a result's instruction rests on besides its verdict: four neutral
 * facts, read from the result by `getVerdictBasis`
 * (`lib/domain/verdict-basis.ts`). A share signs them so the recipient's
 * band can word the instruction the way the sender's did; the wording
 * itself is never stored.
 */
export const verdictBasisSchema = z.object({
  /** `threatInfo.confidenceLabel`; "low" when there is none. */
  confidence: z.enum(["low", "moderate", "high"]),
  /** The engine scored nothing against the link; false when unknown. */
  clean: z.boolean(),
  /** A check was limited or the browser could follow an unchecked redirect. */
  partial: z.boolean(),
  /** A reputation source confirmed the threat (`hasConfirmedReputationHit`). */
  confirmed: z.boolean(),
});

export type VerdictBasis = z.infer<typeof verdictBasisSchema>;

export const sharedSnapshotSchema = z.object({
  verdict: verdictSchema,
  url: z.string().check(z.maxLength(2048)),
  summary: z.string().check(z.maxLength(600)),
  capturedAt: z.string().check(z.maxLength(128)),
  // Added with the eight-cell strip; links shared before it still parse.
  signature: z.catch(z.optional(signalSignatureSchema), undefined),
  // Added so a recipient's instruction matches the sender's. Links shared
  // before it (or with a malformed basis) still parse and keep the hedged
  // instruction.
  basis: z.catch(z.optional(verdictBasisSchema), undefined),
});

export type SharedSnapshot = z.infer<typeof sharedSnapshotSchema>;
