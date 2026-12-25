import { afterEach, describe, expect, it, vi } from "vitest";

import { readNdjsonStream } from "@/lib/client/ndjson";
import {
  sanitizeAnalyzeEvent,
  sanitizeBatchEvent,
} from "@/lib/domain/runtime-safety";
import { createNdjsonResponse } from "@/lib/server/stream";

const SCAN_ID = "5f0c2a8e-3b1d-4c6e-9a7f-2d4b6c8e0a1f";
const scanStream = {
  errorType: "scan_error" as const,
  correlationId: SCAN_ID,
  summary: "The scan failed unexpectedly.",
  logEvent: "scan.failed",
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("createNdjsonResponse", () => {
  it("aborts the run signal when the client cancels mid-stream", async () => {
    let observedSignal: AbortSignal | null = null;
    let releaseRun = () => {};
    const runHeld = new Promise<void>((resolve) => {
      releaseRun = resolve;
    });
    let sendAfterCancel: (() => void) | null = null;

    const response = createNdjsonResponse(async (writer, clientGone) => {
      observedSignal = clientGone;
      writer.send({ type: "batch_started", total: 1, startedAt: "t" });
      sendAfterCancel = () =>
        writer.send({ type: "batch_complete", results: [] });
      await runHeld;
    }, scanStream);

    const reader = response.body?.getReader();
    expect(reader).toBeDefined();
    await reader?.read();
    await reader?.cancel();

    expect(observedSignal).not.toBeNull();
    expect((observedSignal as AbortSignal | null)?.aborted).toBe(true);

    // Sends after disconnect must be swallowed, not thrown.
    expect(() => sendAfterCancel?.()).not.toThrow();
    releaseRun();
  });

  it("writes a terminal scan_error the client reader can parse", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = createNdjsonResponse(async () => {
      throw new Error(
        "ONNXRuntime failed WRONGPASS s3cret-token redis://default:s3cret-token@cache.internal",
      );
    }, scanStream);

    const rawEvents: unknown[] = [];
    await readNdjsonStream(response, (event) => {
      rawEvents.push(event);
    });
    // One reference per scan: the last line cites the route's own scan id.
    const expected = {
      type: "scan_error",
      error: {
        code: "internal_error",
        message: `The scan failed unexpectedly. Reference: ${SCAN_ID}.`,
        retryable: true,
      },
    };
    expect(rawEvents).toEqual([expected]);
    expect(sanitizeAnalyzeEvent(rawEvents[0])).toEqual(expected);
    // Logged with its text, and with the connection string redacted.
    expect(String(errorSpy.mock.calls[0]?.[0])).toContain("s3cret-token [url]");
  });

  it("ends a batch stream with batch_error", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const response = createNdjsonResponse(
      async (writer) => {
        writer.send({ type: "batch_started", total: 2, startedAt: "t" });
        throw new Error("pool exhausted");
      },
      {
        errorType: "batch_error",
        correlationId: "batch-1234",
        summary: "The batch failed unexpectedly.",
        logEvent: "batch.failed",
      },
    );

    const rawEvents: unknown[] = [];
    await readNdjsonStream(response, (event) => {
      rawEvents.push(event);
    });
    const parsed = rawEvents.flatMap((event) => {
      const sanitized = sanitizeBatchEvent(event);
      return sanitized ? [sanitized] : [];
    });

    expect(parsed.map((event) => event.type)).toEqual([
      "batch_started",
      "batch_error",
    ]);
    expect(JSON.stringify(rawEvents)).not.toContain("pool exhausted");
    const batchError = parsed.at(-1);
    expect(batchError?.type === "batch_error" && batchError.error.message).toBe(
      "The batch failed unexpectedly. Reference: batch-1234.",
    );
  });
});
