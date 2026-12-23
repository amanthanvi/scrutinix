import { act, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  AnalyzerRuntimeProvider,
  useAnalyzerRuntime,
} from "@/components/scrutinix/analyzer-runtime";
import { ScannerVisitScope } from "@/components/scrutinix/scanner-visit";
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
      <output data-testid="batch-error">{batch.state.error?.code}</output>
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
    const save = vi.fn();
    const { result } = renderHook(() => useBatchStream(save));
    await act(() => result.current.startBatch(urls));
    const { error, isStreaming, items } = result.current.state;
    expect(isStreaming).toBe(false);
    const gap = missing && terminal !== "full";
    expect(items.map((item) => item.result?.url)).toEqual(
      gap ? [urls[0], undefined, urls[2]] : urls,
    );
    expect(save.mock.calls.map(([row]) => row.url).sort()).toEqual(
      gap ? [urls[0], urls[2]] : urls,
    );
    if (gap) expect(error?.code).toBe("stream_truncated");
    else expect(error).toBeNull();
  },
);

it("keeps indexed results and a gap warning on Back without saving or requesting twice", async () => {
  const urls = [
    "https://a.example/",
    "https://b.example/",
    "https://c.example/",
  ];
  const events = [
    { type: "url_complete", index: 0, result: minimalResult("a", urls[0]!) },
    ...[undefined, -1, 0, 3].map((index) => ({
      type: "url_complete",
      index,
      result: minimalResult("bad", urls[1]!),
    })),
    { type: "url_complete", index: 2, result: minimalResult("c", urls[2]!) },
    { type: "batch_complete", results: [] },
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(events.map((event) => JSON.stringify(event)).join("\n")),
    ),
  );
  const visit = (key: string) => (
    <ScannerVisitScope>
      <AnalyzerRuntimeProvider key={key} visitKey="scanner">
        <Probe />
      </AnalyzerRuntimeProvider>
    </ScannerVisitScope>
  );
  const { rerender } = render(visit("first"));
  await act(async () => screen.getByRole("button", { name: "go" }).click());
  await screen.findByText("stream_truncated");
  const completed = [urls[0], urls[2]].join(",");
  expect(screen.getByTestId("results").textContent).toBe(completed);
  expect(screen.getByTestId("queue-size").textContent).toBe("2");
  rerender(visit("back"));
  expect(screen.getByTestId("batch-error").textContent).toBe(
    "stream_truncated",
  );
  expect(screen.getByTestId("results").textContent).toBe(completed);
  expect(screen.getByTestId("queue-size").textContent).toBe("0");
  expect(fetch).toHaveBeenCalledTimes(1);
});

it.each([true, false])(
  "accepts one completion per position for repeated links with a full terminal array %s",
  async (full) => {
    const url = "https://a.example/";
    const events = [
      ...[undefined, -1, 2, 1, 1, 0].map((index, i) => ({
        type: "url_complete",
        index,
        result: minimalResult(String(i), url),
      })),
      {
        type: "batch_complete",
        results: full
          ? [minimalResult("again-0", url), minimalResult("again-1", url)]
          : [],
      },
    ];
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(events.map((event) => JSON.stringify(event)).join("\n")),
    );
    const save = vi.fn();
    const { result } = renderHook(() => useBatchStream(save));
    await act(() => result.current.startBatch([url, url]));
    expect(result.current.state.results.map((row) => row.id)).toEqual([
      "5",
      "3",
    ]);
    expect(save.mock.calls.map(([row]) => row.id)).toEqual(["3", "5"]);
    expect(result.current.state.error).toBeNull();
  },
);

describe("matching legacy batch positions", () => {
  const a = minimalResult("a", "https://a.example/");
  const b = minimalResult("b", "https://b.example/");
  it.each([
    { results: [a, b], expected: ["a", "b"] },
    { results: [null, b], expected: [null, "b"] },
    { results: [a, a], expected: ["a", null] },
    { results: [a, {}, b], expected: [null, null] },
  ])(
    "keeps matching rows and saves each once, case %#",
    async ({ results, expected }) => {
      const events = [
        // A valid index does not make this the right result for that link.
        { type: "url_complete", index: 0, result: b },
        { type: "batch_complete", results },
      ];
      vi.stubGlobal(
        "fetch",
        async () =>
          new Response(events.map((event) => JSON.stringify(event)).join("\n")),
      );
      const save = vi.fn();
      const { result } = renderHook(() => useBatchStream(save));
      await act(() =>
        result.current.startBatch(["A.example#local", "https://b.example"]),
      );
      const { items, error } = result.current.state;
      expect(items.map((item) => item.result?.id ?? null)).toEqual(expected);
      expect(save.mock.calls.map(([row]) => row.id)).toEqual(
        expected.filter(Boolean),
      );
      expect(error?.code).toBe(
        expected.includes(null) ? "stream_truncated" : undefined,
      );
    },
  );
});

it("keeps a result whose address the server encodes differently", async () => {
  // Chromium writes "|" in a path as "%7C". Node keeps it as typed.
  const piped = minimalResult("piped", "https://a.example/x%7Cy");
  const plain = minimalResult("plain", "https://b.example/");
  const events = [
    { type: "url_complete", index: 0, result: plain },
    { type: "url_complete", index: 0, result: piped },
    { type: "url_complete", index: 1, result: plain },
    { type: "batch_complete", results: [] },
  ];
  vi.stubGlobal(
    "fetch",
    async () =>
      new Response(events.map((event) => JSON.stringify(event)).join("\n")),
  );
  const save = vi.fn();
  const { result } = renderHook(() => useBatchStream(save));
  await act(() =>
    result.current.startBatch(["https://a.example/x|y", "https://b.example/"]),
  );
  expect(result.current.state.results.map((row) => row.id)).toEqual([
    "piped",
    "plain",
  ]);
  expect(save).toHaveBeenCalledTimes(2);
  expect(result.current.state.error).toBeNull();
});

vi.mock("@/components/ui/lazy-toaster", () => ({
  getToast: async () => (await import("sonner")).toast,
}));
