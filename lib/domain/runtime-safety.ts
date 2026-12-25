import {
  analyzeEventSchema,
  batchEventSchema,
  historyTimeSchema,
  parseAnalysisResult as sanitizeAnalysisResult,
  parseApiError,
  SHARED_PAYLOAD_MAX_LENGTH,
  sharedSnapshotSchema,
  type SharedSnapshot,
  type AnalyzeEvent,
  type ApiError,
  type ParsedBatchEvent,
  type HistoryEntry,
} from "@/lib/domain/schemas";

/**
 * Boundary sanitizers for data arriving from the NDJSON stream, the shared
 * result cache, or IndexedDB history. All shape knowledge lives in
 * lib/domain/schemas.ts; these wrappers only choose fallbacks and convert
 * parse failures into nulls.
 */

export { sanitizeAnalysisResult };

export function sanitizeHistoryEntry(value: unknown): HistoryEntry | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }

  const record = value as Record<string, unknown>;
  // Keep missing completions unknown. The browser's save time is a separate
  // fallback and the time of this read says nothing about the scan.
  const result = sanitizeAnalysisResult(record, "");
  if (!result) {
    return null;
  }

  // Legacy results can use the same timestamp for all three fields.
  // Discard impossible dates before they reach the evidence or an export.
  const { metadata } = result;
  const completedAt = historyTimeSchema.parse(metadata.completedAt);
  return {
    ...result,
    metadata: {
      ...metadata,
      startedAt: historyTimeSchema.parse(metadata.startedAt) || completedAt,
      completedAt,
      checkedAt: historyTimeSchema.parse(metadata.checkedAt) || completedAt,
    },
    savedAt: historyTimeSchema.parse(record.savedAt) || completedAt,
  };
}

export function sanitizeApiErrorResponse(
  value: unknown,
  fallbackMessage: string,
): ApiError {
  const record =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  return parseApiError(record?.error ?? value, fallbackMessage);
}

export function sanitizeAnalyzeEvent(value: unknown): AnalyzeEvent | null {
  const result = analyzeEventSchema.safeParse(value);
  return result.success ? result.data : null;
}

export function sanitizeBatchEvent(value: unknown): ParsedBatchEvent | null {
  const result = batchEventSchema.safeParse(value);
  return result.success ? result.data : null;
}

/**
 * Parse a `?shared=` value. Accepts both encodings that have shipped
 * (URI-encoded and raw JSON inside base64) and validates the result, so a
 * tampered or truncated link yields null rather than a broken view. Raw
 * JSON is tried first: URI-encoded JSON starts with "%7B" and never parses
 * as it stands, but decoding raw JSON would rewrite the escapes in its URL.
 */
export function decodeSharedSnapshot(
  payload: string | null | undefined,
): SharedSnapshot | null {
  if (!payload || payload.length > SHARED_PAYLOAD_MAX_LENGTH) {
    return null;
  }

  const parse = (text: string): SharedSnapshot | null => {
    const parsed = sharedSnapshotSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  };

  try {
    const decoded = atob(payload);
    try {
      return parse(decoded);
    } catch {
      return parse(decodeURIComponent(decoded));
    }
  } catch {
    return null;
  }
}
