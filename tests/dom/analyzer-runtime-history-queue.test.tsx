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

it.each([
  { terminal: "full", missing: true },
  { terminal: "empty", missing: true },
  { terminal: "malformed", missing: true },
  { terminal: "malformed", missing: false },
])(
  "keeps batch positions with a $terminal terminal array and missing row $missing",
  async ({ terminal, missing }) => {
    const urls = [
      "https://a.example/",
      "https://b.example/",
      "https://c.example/",
    ];
    const final = urls.map((url, index) => minimalResult(String(index), url));
    const events = [
      { type: "url_complete", index: 0, result: final[0] },
      { type: "url_complete", index: 1, result: missing ? null : final[1] },
      { type: "url_complete", index: 2, result: final[2] },
      {
        type: "batch_complete",
        results:
          terminal === "empty"
            ? []
            : terminal === "full"
              ? final
              : [final[0], null, final[2]],
      },
    ];
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(events.map((event) => JSON.stringify(event)).join("\n")),
    );
    const { result } = renderHook(() => useBatchStream());
    await act(() => result.current.startBatch(urls));
    const { error, isStreaming, items } = result.current.state;
    expect(isStreaming).toBe(false);
    const gap = missing && terminal !== "full";
    expect(items.map((item) => item.result?.url)).toEqual(
      gap ? [urls[0], undefined, urls[2]] : urls,
    );
    if (gap) expect(error?.code).toBe("stream_truncated");
    else expect(error).toBeNull();
  },
);

vi.mock("@/components/ui/lazy-toaster", () => ({
  getToast: async () => (await import("sonner")).toast,
}));
