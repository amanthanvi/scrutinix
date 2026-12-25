import { lookup } from "node:dns/promises";
import { EventEmitter } from "node:events";
import http from "node:http";
import https from "node:https";

import { afterEach, describe, expect, it, vi } from "vitest";

import { runRedirectSignal } from "@/lib/server/signals/redirect-chain";

vi.mock("node:dns/promises", () => ({
  lookup: vi.fn(),
}));

vi.mock("node:http", () => ({
  default: {
    request: vi.fn(),
  },
}));

vi.mock("node:https", () => ({
  default: {
    request: vi.fn(),
  },
}));

const lookupMock = vi.mocked(lookup);
const requestMock = vi.mocked(http.request);

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe("runRedirectSignal", () => {
  it("records a reachable public target", async () => {
    mockLookupAll([{ address: "93.184.216.34", family: 4 }]);
    mockHttpResponse(200);

    const result = await runRedirectSignal("http://example.test/start");

    expect(result.finalUrl).toBe("http://example.test/start");
    expect(result.totalHops).toBe(0);
    expect(result.httpsUpgraded).toBe(false);
    expect(result.reachable).toBe(true);
    expect(result.terminalStatus).toBe(200);
    expect(result.terminalError).toBeNull();
    expect(result.observations).toEqual([]);
    expect(result.hops).toEqual([
      {
        url: "http://example.test/start",
        status: 200,
      },
    ]);
  });

  it("does not analyze terminal HTML beyond the capture limit", async () => {
    mockLookupAll([{ address: "93.184.216.34", family: 4 }]);
    mockHtmlResponse(`${"a".repeat(64 * 1024)}<script>eval('late')</script>`);

    const result = await runRedirectSignal("http://example.test/start");

    expect(result.content?.obfuscationHints).not.toContain("eval() call");
  });

  it("analyzes terminal HTML captured normally within the deadline", async () => {
    mockLookupAll([{ address: "93.184.216.34", family: 4 }]);
    mockHtmlResponse("<html><script>eval('captured')</script></html>");

    const result = await runRedirectSignal("http://example.test/start");

    expect(result.content?.obfuscationHints).toContain("eval() call");
  });

  it("caps terminal HTML capture by the remaining aggregate deadline", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-02T12:00:00.000Z"));
    mockLookupAll([{ address: "93.184.216.34", family: 4 }]);
    mockLookupAll([{ address: "93.184.216.34", family: 4 }]);
    // Two slow answers, each inside the 8 s one request may take.
    mockHttpResponse(302, "/page", 6_000);
    const response = mockDelayedHtmlHeaders(5_750);

    const pending = runRedirectSignal("http://example.test/start");
    await vi.advanceTimersByTimeAsync(11_750);
    expect(response.destroy).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(249);
    expect(response.destroy).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    const result = await pending;

    expect(response.destroy).toHaveBeenCalledTimes(1);
    expect(result.terminalStatus).toBe(200);
    expect(result.content).toBeNull();
  });

  it("destroys terminal HTML immediately when no signal budget remains", async () => {
    vi.useFakeTimers();
    const startedAt = Date.parse("2026-08-02T12:00:00.000Z");
    vi.setSystemTime(startedAt);
    mockLookupAll([{ address: "93.184.216.34", family: 4 }]);
    // A held-up process reads the headers after the deadline has passed.
    const response = mockDelayedHtmlHeaders(5_000, () =>
      vi.setSystemTime(startedAt + 12_000),
    );

    const pending = runRedirectSignal("http://example.test/start");
    await vi.advanceTimersByTimeAsync(5_000);
    const result = await pending;

    expect(response.destroy).toHaveBeenCalledTimes(1);
    expect(result.terminalStatus).toBe(200);
    expect(result.content).toBeNull();
  });

  it("stops during hostname resolution when the scan is cancelled", async () => {
    lookupMock.mockImplementationOnce(() => new Promise(() => {}) as never);
    const controller = new AbortController();

    const pending = runRedirectSignal(
      "http://example.test/start",
      controller.signal,
    );
    controller.abort();
    const result = await pending;

    expect(requestMock).not.toHaveBeenCalled();
    expect(result.terminalError).toContain("cancelled");
  });

  it("blocks a redirect target that resolves to a private address", async () => {
    mockLookupAll([{ address: "93.184.216.34", family: 4 }]);
    mockLookupAll([{ address: "10.0.0.8", family: 4 }]);
    mockHttpResponse(302, "http://internal.example.test/admin");

    const result = await runRedirectSignal("http://example.test/start");

    // The gate is asked about the next host itself, before any request to it.
    expect(lookupMock).toHaveBeenLastCalledWith(
      "internal.example.test",
      expect.anything(),
    );
    expect(requestMock).toHaveBeenCalledTimes(1);
    expect(result.finalUrl).toBe("http://internal.example.test/admin");
    expect(result.totalHops).toBe(1);
    expect(result.reachable).toBe(false);
    expect(result.terminalStatus).toBe(302);
    expect(result.terminalError).toContain("private");
    expect(result.observations).toEqual([result.terminalError]);
    expect(result.hops).toEqual([
      {
        url: "http://example.test/start",
        status: 302,
        location: "http://internal.example.test/admin",
      },
    ]);
  });

  it("blocks an initial private literal target before a request", async () => {
    const result = await runRedirectSignal("http://127.0.0.1:3000/start");

    expect(lookupMock).not.toHaveBeenCalled();
    expect(requestMock).not.toHaveBeenCalled();
    expect(result.reachable).toBe(false);
    expect(result.terminalStatus).toBeNull();
    expect(result.terminalError).toContain("private");
    expect(result.hops).toEqual([]);
  });

  it("reports a reachable terminal response before the redirect limit", async () => {
    mockLookupAll([{ address: "93.184.216.34", family: 4 }]);
    mockLookupAll([{ address: "93.184.216.34", family: 4 }]);
    mockHttpResponse(302, "/landing");
    mockHttpResponse(204);

    const result = await runRedirectSignal("http://example.test/start");

    expect(result.finalUrl).toBe("http://example.test/landing");
    expect(result.totalHops).toBe(1);
    expect(result.reachable).toBe(true);
    expect(result.terminalStatus).toBe(204);
    expect(result.terminalError).toBeNull();
    expect(result.observations).toEqual([]);
    expect(result.hops).toEqual([
      {
        url: "http://example.test/start",
        status: 302,
        location: "/landing",
      },
      {
        url: "http://example.test/landing",
        status: 204,
      },
    ]);
  });

  it("marks the chain incomplete when redirect resolution exhausts the budget", async () => {
    vi.useFakeTimers();
    const startedAt = new Date("2026-08-02T12:00:00.000Z");
    vi.setSystemTime(startedAt);
    mockLookupAll([{ address: "93.184.216.34", family: 4 }]);
    lookupMock.mockImplementationOnce(async () => {
      vi.setSystemTime(startedAt.getTime() + 12_000);
      return [{ address: "93.184.216.34", family: 4 }] as never;
    });
    mockHttpResponse(302, "http://landing.example.test/next");

    const result = await runRedirectSignal("http://example.test/start");

    expect(requestMock).toHaveBeenCalledTimes(1);
    expect(result.finalUrl).toBe("http://example.test/start");
    expect(result.reachable).toBe(false);
    expect(result.terminalStatus).toBe(302);
    expect(result.terminalError).toBe(
      "The redirect probe stopped before the chain was fully followed (time budget exhausted).",
    );
    expect(result.observations).toEqual([result.terminalError]);
    expect(result.hops).toEqual([
      {
        url: "http://example.test/start",
        status: 302,
        location: "http://landing.example.test/next",
      },
    ]);
  });

  it("does not return raw redirect exception text", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mockLookupAll([{ address: "93.184.216.34", family: 4 }]);
    requestMock.mockImplementationOnce(() =>
      failedRequest(
        new Error(
          "socket hang up redis://default:s3cret-token@cache.internal ONNXRuntime",
        ),
      ),
    );

    const result = await runRedirectSignal(
      "http://example.test/start",
      undefined,
      "scan-1234",
    );

    expect(result.reachable).toBe(false);
    // The result states the scan's reference once; the row stays plain.
    expect(result.terminalError).toBe(
      "The redirect probe failed unexpectedly.",
    );

    const logged = errorSpy.mock.calls.map((call) => String(call[0])).join("");
    expect(logged).toContain('"correlationId":"scan-1234"');
    expect(logged).toContain("ONNXRuntime");
    expect(logged).not.toContain("example.test");
    expect(logged).not.toContain("redis://");
  });

  it("reports an indeterminate result when the redirect limit is exhausted", async () => {
    lookupMock.mockResolvedValue([
      { address: "93.184.216.34", family: 4 },
    ] as never);
    for (let index = 1; index <= 5; index += 1) {
      mockHttpResponse(302, `/hop-${index}`);
    }

    const result = await runRedirectSignal("http://example.test/start");

    expect(result.finalUrl).toBe("http://example.test/hop-4");
    expect(result.totalHops).toBe(5);
    expect(result.reachable).toBe(false);
    expect(result.terminalStatus).toBe(302);
    expect(result.terminalError).toBe(
      "We stopped after opening 5 addresses; the last one still redirected.",
    );
    expect(result.observations).toEqual([result.terminalError]);
    expect(result.hops.at(-1)).toEqual({
      url: "http://example.test/hop-4",
      status: 302,
      location: "/hop-5",
    });
  });

  it("keeps one address's answer when there's no route to the next", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const dualStack: Array<{ address: string; family: 4 | 6 }> = [
      { address: "93.184.216.34", family: 4 },
      { address: "2606:4700:4700::1111", family: 6 },
    ];

    for (const code of [
      "ENETUNREACH",
      "EHOSTUNREACH",
      "EADDRNOTAVAIL",
      "EAFNOSUPPORT",
    ]) {
      mockLookupAll(dualStack);
      mockRequestError("ECONNREFUSED");
      mockRequestError(code);
      expect(
        (await runRedirectSignal("http://example.test/")).terminalError,
        code,
      ).toBe("The host refused the redirect probe on the target port.");
    }

    // No address could be tried at all: said plainly, and still partial.
    mockLookupAll(dualStack.slice(1));
    mockRequestError("ENETUNREACH");
    expect(await runRedirectSignal("http://example.test/")).toMatchObject({
      reachable: false,
      terminalError: "Our server had no network route to the host's address.",
    });
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("sends a hostname as the TLS server name, never an IP address", async () => {
    const httpsMock = vi.mocked(https.request);
    mockLookupAll([{ address: "93.184.216.34", family: 4 }]);
    httpsMock.mockImplementation(() =>
      failedRequest(codedError("ECONNREFUSED")),
    );

    for (const url of [
      "https://example.test./",
      "https://93.184.216.34/",
      "https://[2606:4700:4700::1111]/",
    ]) {
      await runRedirectSignal(url);
    }

    expect(
      httpsMock.mock.calls.map(
        ([options]) => (options as https.RequestOptions).servername,
      ),
    ).toEqual(["example.test", undefined, undefined]);
  });
});

function codedError(code: string) {
  return Object.assign(new Error(`connect ${code}`), { code });
}

function failedRequest(failure: Error) {
  return {
    once: vi.fn((event: string, handler: (error: Error) => void) => {
      if (event === "error") queueMicrotask(() => handler(failure));
    }),
    destroy: vi.fn(),
    end: vi.fn(),
  } as never;
}

function mockRequestError(code: string) {
  requestMock.mockImplementationOnce(() => failedRequest(codedError(code)));
}

function mockLookupAll(records: Array<{ address: string; family: 4 | 6 }>) {
  lookupMock.mockResolvedValueOnce(records as never);
}

/** The next request, which must connect to the address the gate vetted. */
function mockRequest(start: (answer: (response: unknown) => void) => void) {
  requestMock.mockImplementationOnce(((
    options: unknown,
    answer: (response: unknown) => void,
  ) => {
    expect(options).toMatchObject({
      hostname: "93.184.216.34",
      headers: { host: "example.test" },
    });
    return { once: vi.fn(), destroy: vi.fn(), end: () => start(answer) };
  }) as never);
}

function mockHttpResponse(statusCode: number, location?: string, delayMs = 0) {
  const response = {
    headers: location ? { location } : {},
    statusCode,
    destroy: vi.fn(),
  };
  mockRequest((answer) => {
    if (delayMs > 0) setTimeout(() => answer(response), delayMs);
    else queueMicrotask(() => answer(response));
  });
}

function htmlResponse() {
  return Object.assign(new EventEmitter(), {
    headers: { "content-type": "text/html" },
    statusCode: 200,
    destroy: vi.fn(),
  });
}

function mockHtmlResponse(body: string) {
  const response = htmlResponse();
  mockRequest((answer) =>
    queueMicrotask(() => {
      answer(response);
      queueMicrotask(() => {
        response.emit("data", Buffer.from(body));
        response.emit("end");
      });
    }),
  );
}

function mockDelayedHtmlHeaders(delayMs: number, onHeaders?: () => void) {
  const response = htmlResponse();
  mockRequest((answer) =>
    setTimeout(() => {
      onHeaders?.();
      answer(response);
    }, delayMs),
  );
  return response;
}
