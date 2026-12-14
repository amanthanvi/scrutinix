import { vi } from "vitest";

import type { AnalyzeEvent } from "@/lib/domain/types";

/** Queue responses even if the scanner is still loading its validators. */
export function stubScanStream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(stream) {
      controller = stream;
    },
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(body, {
          headers: { "content-type": "application/x-ndjson" },
        }),
    ),
  );
  const encoder = new TextEncoder();
  return {
    send(...events: AnalyzeEvent[]) {
      const lines = events.map((event) => JSON.stringify(event)).join("\n");
      controller.enqueue(encoder.encode(`${lines}\n`));
    },
    close() {
      controller.close();
    },
  };
}

export function scanStarted(scanId: string, url: string) {
  return {
    type: "scan_started",
    scanId,
    url,
    cached: false,
    startedAt: "2026-10-06T00:00:00.000Z",
  } as const;
}
