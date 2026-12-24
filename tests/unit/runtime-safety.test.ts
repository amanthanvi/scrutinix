import { describe, expect, it } from "vitest";

import {
  sanitizeAnalysisResult,
  sanitizeAnalyzeEvent,
  sanitizeApiErrorResponse,
  sanitizeBatchEvent,
  sanitizeHistoryEntry,
} from "@/lib/domain/runtime-safety";
import {
  createPendingSignalResults,
  type AnalysisResult,
} from "@/lib/domain/types";

describe("runtime boundary sanitizers", () => {
  it("sanitizes analysis results through the runtime schema", () => {
    const result = sanitizeAnalysisResult({
      id: "",
      url: "https://example.com/",
      verdict: "not-a-verdict",
      signals: createPendingSignalResults(),
      threatInfo: {
        verdict: "suspicious",
        confidence: 2,
        confidenceLabel: "unknown",
        score: -1,
      },
      metadata: {
        scanId: "legacy-scan",
        completedAt: "2026-04-01T00:00:00.000Z",
        signalCount: -10,
        durationMs: -1,
      },
    });

    expect(result).toMatchObject({
      url: "https://example.com/",
      verdict: "suspicious",
      threatInfo: {
        confidence: 1,
        confidenceLabel: "low",
        score: 0,
      },
      metadata: {
        startedAt: "2026-04-01T00:00:00.000Z",
        completedAt: "2026-04-01T00:00:00.000Z",
        signalCount: 0,
        durationMs: 0,
      },
    });
    expect(result?.id).toBe("legacy-scan");
  });

  it("sanitizes analyze events and rejects invalid event payloads", () => {
    expect(
      sanitizeAnalyzeEvent({
        type: "scan_started",
        scanId: "scan-1",
        url: "https://example.com/",
        startedAt: "2026-04-01T00:00:00.000Z",
        cached: "yes",
      }),
    ).toEqual({
      type: "scan_started",
      scanId: "scan-1",
      url: "https://example.com/",
      cached: false,
      startedAt: "2026-04-01T00:00:00.000Z",
    });

    expect(
      sanitizeAnalyzeEvent({
        type: "signal_result",
        name: "not-a-signal",
        result: {},
      }),
    ).toBeNull();

    expect(
      sanitizeAnalyzeEvent({
        type: "scan_complete",
        result: buildResult("https://example.com/"),
      }),
    ).toMatchObject({
      type: "scan_complete",
      result: {
        url: "https://example.com/",
      },
    });

    expect(
      sanitizeAnalyzeEvent({
        type: "scan_error",
      }),
    ).toEqual({
      type: "scan_error",
      error: {
        code: "unexpected_error",
        message: "The scan failed.",
        retryable: false,
      },
    });
  });

  it.each([undefined, "1", -3, 0.5])(
    "drops a completion with invalid index %s instead of assigning it to the first link",
    (index) => {
      expect(
        sanitizeBatchEvent({
          type: "url_complete",
          index,
          result: buildResult("https://example.com/"),
        }),
      ).toBeNull();
    },
  );

  it("sanitizes batch events without shifting results around invalid rows", () => {
    expect(
      sanitizeBatchEvent({
        type: "url_complete",
        index: 0,
        result: buildResult("https://example.com/"),
      }),
    ).toMatchObject({
      type: "url_complete",
      index: 0,
      url: "https://example.com/",
      result: {
        url: "https://example.com/",
      },
    });

    expect(
      sanitizeBatchEvent({
        type: "batch_complete",
        results: [null, buildResult("https://example.com/"), "bad"],
      }),
    ).toMatchObject({
      type: "batch_complete",
      results: [null, { url: "https://example.com/" }, null],
    });

    expect(
      sanitizeBatchEvent({
        type: "url_started",
        index: 0,
        url: "",
      }),
    ).toBeNull();
  });

  it("coerces a garbage verdict to error when no threat info exists", () => {
    const result = sanitizeAnalysisResult({
      id: "scan-2",
      url: "https://example.com/",
      verdict: 42,
      signals: {},
      threatInfo: null,
      metadata: {},
    });

    expect(result?.verdict).toBe("error");
    expect(result?.signals.virusTotal.status).toBe("error");
  });

  it("rejects incomplete analysis-result envelopes", () => {
    expect(sanitizeAnalysisResult({})).toBeNull();
    expect(
      sanitizeAnalysisResult({
        id: "scan-1",
        url: "",
        signals: {},
        metadata: {},
      }),
    ).toBeNull();
    expect(
      sanitizeAnalysisResult({
        url: "https://example.com/",
        signals: {},
        metadata: {},
      }),
    ).toBeNull();
  });

  it("keeps each saved time independent and rejects malformed metadata containers", () => {
    const sample = {
      ...buildResult("https://example.com/"),
      metadata: { completedAt: 42 },
    };
    for (const day of ["01", "02"]) {
      const savedAt = `2026-05-${day}T12:00:00.000Z`;
      expect(
        sanitizeHistoryEntry({ ...sample, savedAt, urlKey: "internal" }),
      ).toEqual({
        ...sample,
        savedAt,
        metadata: {
          scanId: "",
          startedAt: "",
          completedAt: "",
          checkedAt: "",
          cacheHit: false,
          partialFailure: false,
          durationMs: 0,
          signalCount: 8,
        },
      });
    }
    for (const metadata of [null, [], new Map(), new Date(), "bad"]) {
      expect(sanitizeAnalysisResult({ ...sample, metadata })).toBeNull();
    }
  });

  it("uses real calendar dates with explicit zones for history", () => {
    const sample = buildResult("https://example.com/");
    const savedAt = "2024-02-29T10:15:00+02:00";
    expect(sanitizeHistoryEntry({ ...sample, savedAt })?.savedAt).toBe(savedAt);
    expect(
      sanitizeHistoryEntry({
        ...sample,
        savedAt: "2026-02-29T00:00:00Z",
        metadata: { completedAt: "2026-06-31T00:00:00Z" },
      }),
    ).toMatchObject({
      savedAt: "",
      metadata: { startedAt: "", completedAt: "", checkedAt: "" },
    });
  });

  it("uses event defaults even for omitted fields and rejects missing completion data", () => {
    expect(
      sanitizeAnalyzeEvent({
        type: "scan_started",
        scanId: "id",
        url: "link",
        startedAt: "t",
      }),
    ).toMatchObject({ cached: false });
    expect(
      sanitizeBatchEvent({ type: "batch_started", startedAt: "t" }),
    ).toMatchObject({ total: 0 });
    expect(
      sanitizeBatchEvent({ type: "url_started", url: "link" }),
    ).toMatchObject({ index: 0 });
    expect(sanitizeBatchEvent({ type: "batch_complete" })).toMatchObject({
      results: [],
    });
    expect(sanitizeBatchEvent({ type: "batch_error" })).toMatchObject({
      error: { message: "The batch scan failed." },
    });
    expect(sanitizeAnalyzeEvent({ type: "scan_complete" })).toBeNull();
    expect(sanitizeBatchEvent({ type: "url_complete" })).toBeNull();
  });

  it("keeps engine order and field defaults while dropping invalid entries and extra keys", () => {
    const read = (results: unknown) =>
      sanitizeHistoryEntry({
        ...buildResult("https://fixture.scrutinix.test/"),
        signals: { virusTotal: { status: "success", data: { results } } },
      })?.signals.virusTotal.data?.results;
    expect(read(null)).toEqual([]);
    expect(read(undefined)).toEqual([]);
    expect(
      read([
        null,
        { engine: "A", category: "harmless", result: "clean", extra: true },
        [],
        { engine: 1, result: false },
        "invalid",
        { engine: "", category: "", result: null },
        { engine: "B", category: "malicious", result: "phishing" },
      ]),
    ).toStrictEqual([
      { engine: "A", category: "harmless", result: "clean" },
      { engine: "Unknown engine", category: "unknown", result: null },
      { engine: "", category: "", result: null },
      { engine: "B", category: "malicious", result: "phishing" },
    ]);
  });

  it("restores legacy history entries and backfills savedAt", () => {
    const entry = sanitizeHistoryEntry({
      ...buildResult("https://example.com/legacy"),
      savedAt: undefined,
    });

    expect(entry).toMatchObject({
      url: "https://example.com/legacy",
      savedAt: "2026-04-01T00:00:01.000Z",
    });

    expect(sanitizeHistoryEntry("not-an-entry")).toBeNull();
    expect(sanitizeHistoryEntry(null)).toBeNull();
  });

  it("rejects events with an unknown type", () => {
    expect(sanitizeAnalyzeEvent({ type: "mystery_event" })).toBeNull();
    expect(sanitizeBatchEvent({ type: "keepalive" })).toBeNull();
    expect(sanitizeAnalyzeEvent(null)).toBeNull();
  });

  it("sanitizes API error responses without leaking malformed fields", () => {
    expect(
      sanitizeApiErrorResponse(
        {
          error: {
            code: 500,
            message: "Rate limited",
            retryable: "later",
          },
        },
        "Fallback message",
      ),
    ).toEqual({
      code: "unexpected_error",
      message: "Rate limited",
      retryable: false,
    });

    expect(sanitizeApiErrorResponse("bad", "Fallback message")).toEqual({
      code: "unexpected_error",
      message: "Fallback message",
      retryable: false,
    });
  });
});

function buildResult(url: string): AnalysisResult {
  return {
    id: "scan-1",
    url,
    verdict: "safe",
    signals: createPendingSignalResults(),
    threatInfo: null,
    metadata: {
      scanId: "scan-1",
      startedAt: "2026-04-01T00:00:00.000Z",
      completedAt: "2026-04-01T00:00:01.000Z",
      cacheHit: false,
      partialFailure: false,
      signalCount: 8,
      durationMs: 1_000,
    },
  };
}
