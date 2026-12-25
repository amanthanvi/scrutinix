import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useNdjsonRequest } from "@/hooks/use-ndjson-request";

const OPTIONS = {
  endpoint: "/api/analyze",
  requestLabel: "Scan request",
};
const STOPPED = "The check stopped before it finished. Try again.";

function ndjsonResponse(lines: string[]): Response {
  return new Response(`${lines.join("\n")}\n`, {
    status: 200,
    headers: { "content-type": "application/x-ndjson" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useNdjsonRequest", () => {
  it("streams events to the handler on the happy path", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ndjsonResponse(['{"type":"a"}', '{"type":"b"}'])),
    );

    const { result } = renderHook(() => useNdjsonRequest(OPTIONS));
    const events: unknown[] = [];
    const onError = vi.fn();

    await act(async () => {
      await result.current.start(
        { url: "https://example.com/" },
        {
          onEvent: (event) => {
            events.push(event);
            return (event as { type?: string }).type === "b"
              ? "terminal"
              : "continue";
          },
          onError,
          onAborted: vi.fn(),
        },
      );
    });

    expect(events).toEqual([{ type: "a" }, { type: "b" }]);
    expect(onError).not.toHaveBeenCalled();
  });

  it("ignores events that arrive after the first terminal event", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        ndjsonResponse([
          '{"type":"a"}',
          '{"type":"terminal","n":1}',
          '{"type":"terminal","n":2}',
          '{"type":"b"}',
        ]),
      ),
    );

    const { result } = renderHook(() => useNdjsonRequest(OPTIONS));
    const events: unknown[] = [];
    const onError = vi.fn();

    await act(async () => {
      await result.current.start(
        { url: "https://example.com/" },
        {
          onEvent: (event) => {
            events.push(event);
            return (event as { type?: string }).type === "terminal"
              ? "terminal"
              : "continue";
          },
          onError,
          onAborted: vi.fn(),
        },
      );
    });

    expect(events).toEqual([{ type: "a" }, { type: "terminal", n: 1 }]);
    expect(onError).not.toHaveBeenCalled();
  });

  it("keeps the first terminal event when the rest of the stream is truncated", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            '{"type":"terminal","message":"First failure. Reference: abc."}\n{"type":"scan_error","error":',
            {
              status: 200,
              headers: { "content-type": "application/x-ndjson" },
            },
          ),
      ),
    );

    const { result } = renderHook(() => useNdjsonRequest(OPTIONS));
    const events: unknown[] = [];
    const onError = vi.fn();

    await act(async () => {
      await result.current.start(
        { url: "https://example.com/" },
        {
          onEvent: (event) => {
            events.push(event);
            return (event as { type?: string }).type === "terminal"
              ? "terminal"
              : "continue";
          },
          onError,
          onAborted: vi.fn(),
        },
      );
    });

    expect(events).toEqual([
      { type: "terminal", message: "First failure. Reference: abc." },
    ]);
    expect(onError).not.toHaveBeenCalled();
  });

  it("sanitizes HTTP error payloads", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              error: {
                code: "rate_limited",
                message: "Too many scans.",
                retryable: true,
              },
            }),
            { status: 429 },
          ),
      ),
    );

    const { result } = renderHook(() => useNdjsonRequest(OPTIONS));
    const onError = vi.fn();

    await act(async () => {
      await result.current.start(
        { url: "https://example.com/" },
        { onEvent: vi.fn(), onError, onAborted: vi.fn() },
      );
    });

    expect(onError).toHaveBeenCalledWith({
      code: "rate_limited",
      message: "Too many scans.",
      retryable: true,
    });
  });

  it("maps mid-stream failures to the stream error", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"type":"a"}\n'));
        controller.error(new Error("connection reset"));
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(body, { status: 200 })),
    );

    const { result } = renderHook(() => useNdjsonRequest(OPTIONS));
    const onError = vi.fn();
    const events: unknown[] = [];

    await act(async () => {
      await result.current.start(
        { url: "https://example.com/" },
        {
          onEvent: (event) => {
            events.push(event);
            return "continue";
          },
          onError,
          onAborted: vi.fn(),
        },
      );
    });

    // Chunk delivery before the error is runtime-dependent; the contract is
    // that the failure reaches onError as a sanitized ApiError.
    expect(events.length).toBeLessThanOrEqual(1);
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({
        message: STOPPED,
        retryable: true,
      }),
    );
    expect(onError.mock.calls[0]?.[0]?.message).not.toContain(
      "connection reset",
    );
  });

  it("stops reading as soon as the first terminal event arrives", async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"type":"terminal"}\n'));
        // The server keeps the connection open.
      },
      cancel,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(body)),
    );
    const { result } = renderHook(() => useNdjsonRequest(OPTIONS));
    const onError = vi.fn();
    await result.current.start(
      {},
      {
        onEvent: () => "terminal",
        onError,
        onAborted: vi.fn(),
      },
    );
    expect(cancel).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
  });

  it.each(["cancel", "unmount"])(
    "does not send a pending link after %s",
    async (action) => {
      vi.stubGlobal("fetch", vi.fn());
      const { result, unmount } = renderHook(() => useNdjsonRequest(OPTIONS));
      const onError = vi.fn();
      const onAborted = vi.fn();
      const request = result.current.start(
        {},
        { onEvent: vi.fn(), onError, onAborted },
      );
      if (action === "cancel") result.current.cancel();
      else unmount();
      await request;
      expect(fetch).not.toHaveBeenCalled();
      expect(onError).not.toHaveBeenCalled();
      expect(onAborted).toHaveBeenCalledTimes(action === "cancel" ? 1 : 0);
    },
  );

  it("sends nothing once its page is gone", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const { result, unmount } = renderHook(() => useNdjsonRequest(OPTIONS));
    unmount();
    await result.current.start(
      {},
      { onEvent: vi.fn(), onError: vi.fn(), onAborted: vi.fn() },
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it("reports cancellation through onAborted, not onError", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_input: unknown, init?: RequestInit) =>
          new Promise<Response>((_, reject) => {
            init?.signal?.addEventListener("abort", () =>
              reject(new DOMException("Aborted", "AbortError")),
            );
          }),
      ),
    );

    const { result } = renderHook(() => useNdjsonRequest(OPTIONS));
    const onError = vi.fn();
    const onAborted = vi.fn();

    await act(async () => {
      const pending = result.current.start(
        { url: "https://example.com/" },
        { onEvent: vi.fn(), onError, onAborted },
      );
      await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
      result.current.cancel();
      await pending;
    });

    expect(onAborted).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
  });

  it("ignores abort callbacks from a request superseded by a newer one", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockImplementationOnce(
          (_input: unknown, init?: RequestInit) =>
            new Promise<Response>((_, reject) => {
              init?.signal?.addEventListener("abort", () =>
                reject(new DOMException("Aborted", "AbortError")),
              );
            }),
        )
        .mockResolvedValueOnce(ndjsonResponse(['{"type":"new"}'])),
    );

    const { result } = renderHook(() => useNdjsonRequest(OPTIONS));
    const firstAborted = vi.fn();
    const secondEvents: unknown[] = [];

    await act(async () => {
      const first = result.current.start(
        { url: "https://old.example/" },
        {
          onEvent: vi.fn(),
          onError: vi.fn(),
          onAborted: firstAborted,
        },
      );
      // Let the first request reach fetch before superseding it.
      await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
      const second = result.current.start(
        { url: "https://new.example/" },
        {
          onEvent: (event) => {
            secondEvents.push(event);
            return "terminal";
          },
          onError: vi.fn(),
          onAborted: vi.fn(),
        },
      );
      await Promise.all([first, second]);
    });

    expect(firstAborted).not.toHaveBeenCalled();
    expect(secondEvents).toEqual([{ type: "new" }]);
  });

  it.each([
    ["between lines", '{"type":"scan_started"}\n'],
    ["inside a line", '{"type":"scan_started"}\n{"type":"scan_comp'],
    ["before the first line", ""],
  ])("says what to do when the response ends %s", async (_, body) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(body)),
    );

    const { result } = renderHook(() => useNdjsonRequest(OPTIONS));
    const onError = vi.fn();

    await act(async () => {
      await result.current.start(
        { url: "https://example.com/" },
        {
          onEvent: () => "continue",
          onError,
          onAborted: vi.fn(),
        },
      );
    });

    expect(onError).toHaveBeenCalledExactlyOnceWith({
      code: "stream_truncated",
      message: STOPPED,
      retryable: true,
    });
  });
});
