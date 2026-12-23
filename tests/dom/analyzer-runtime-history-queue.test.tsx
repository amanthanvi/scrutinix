import { act, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  AnalyzerRuntimeProvider,
  useAnalyzerRuntime,
} from "@/components/scrutinix/analyzer-runtime";
import { useBatchStream } from "@/hooks/use-batch-stream";

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

function minimalResult(id: string, url: string) {
  return {
    id,
    url,
    verdict: "safe",
    signals: {},
    threatInfo: null,
    metadata: {
      scanId: id,
      startedAt: "2026-07-01T00:00:00.000Z",
      completedAt: "2026-07-01T00:00:01.000Z",
    },
  };
}

function batchNdjson(urls: string[], streamOnly: boolean): string {
  const lines = [
    JSON.stringify({
      type: "batch_started",
      total: urls.length,
      startedAt: "2026-07-01T00:00:00.000Z",
    }),
    ...urls
      .map((url, index) =>
        JSON.stringify({
          type: "url_complete",
          index,
          url,
          result: minimalResult(`scan-${index}`, url),
        }),
      )
      .reverse(),
    JSON.stringify({
      type: "batch_complete",
      results: streamOnly
        ? []
        : urls.map((url, index) => minimalResult(`scan-${index}`, url)),
    }),
  ];
  return `${lines.join("\n")}\n`;
}

function Probe() {
  const {
    form: { batch },
    history: { historyQueue },
  } = useAnalyzerRuntime();
  return (
    <>
      <button
        type="button"
        onClick={() =>
          void batch.startBatch([
            "https://a.example",
            "https://b.example",
            "https://c.example",
          ])
        }
      >
        go
      </button>
      <output data-testid="results">
        {batch.state.results.map((r) => r.url).join(",")}
      </output>
      <output data-testid="queue-size">{historyQueue.length}</output>
    </>
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("analyzer runtime history queue", () => {
  it.each([true, false])("orders one chunk, stream only %s", async (only) => {
    const urls = [
      "https://a.example/",
      "https://b.example/",
      "https://c.example/",
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(batchNdjson(urls, only), {
            status: 200,
            headers: { "content-type": "application/x-ndjson" },
          }),
      ),
    );

    render(
      <AnalyzerRuntimeProvider>
        <Probe />
      </AnalyzerRuntimeProvider>,
    );

    await act(async () => {
      screen.getByRole("button", { name: "go" }).click();
      // Let the whole stream drain inside a single act pass - this is the
      // scenario where the old single-slot state cell dropped results.
      await Promise.resolve();
    });

    await screen.findByText("3");
    expect(fetch).toHaveBeenCalledWith(
      "/api/analyze/batch?results=stream",
      expect.anything(),
    );
    expect(screen.getByTestId("results").textContent).toBe(urls.join(","));
    expect(screen.getByTestId("queue-size").textContent).toBe("3");
  });
});

it.each([true, false])(
  "recovers a missing result from a full terminal array or reports the gap (stream only %s)",
  async (streamOnly) => {
    const urls = ["https://a.example/", "https://b.example/"];
    const final = urls.map((url, index) => minimalResult(String(index), url));
    const events = [
      { type: "url_complete", index: 0, result: null },
      { type: "url_complete", index: 1, result: final[1] },
      { type: "batch_complete", results: streamOnly ? [] : final },
    ];
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(events.map((event) => JSON.stringify(event)).join("\n")),
    );
    const { result } = renderHook(() => useBatchStream());
    await act(() => result.current.startBatch(urls));
    const { error, isStreaming, results } = result.current.state;
    expect(isStreaming).toBe(false);
    expect(results.map((item) => item.url)).toEqual(
      streamOnly ? urls.slice(1) : urls,
    );
    if (streamOnly) expect(error?.code).toBe("stream_truncated");
    else expect(error).toBeNull();
  },
);

vi.mock("@/components/ui/lazy-toaster", () => ({
  getToast: async () => (await import("sonner")).toast,
}));
