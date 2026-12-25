import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PublicError } from "@/lib/domain/public-error";
import { decodeSharedSnapshot } from "@/lib/domain/runtime-safety";
import type { AnalysisResult, SignalName } from "@/lib/domain/types";
import { classifyUrlLocally } from "@/lib/server/ml/local-classifier";
import { verifySharePayload } from "@/lib/server/share-signing";
import { runDnsSignal } from "@/lib/server/signals/dns";
import { runRedirectSignal } from "@/lib/server/signals/redirect-chain";
import { runSslSignal } from "@/lib/server/signals/ssl";
import {
  batchEvents,
  installAnalyzeHandlers,
  parseNdjsonEvents,
  postAnalyze,
  postBatchAnalyze,
  scanEvents,
  scanRequest,
} from "@/tests/integration/helpers";
import { server } from "@/tests/setup/msw.server";

// DNSBL lookups ride raw DNS, which MSW cannot intercept; stub them out.
vi.mock("@/lib/server/providers/dnsbl", () => ({
  queryDnsbls: vi.fn(async () => ({
    matches: [],
    warnings: [],
  })),
}));

vi.mock("@/lib/server/ml/local-classifier", () => ({
  classifyUrlLocally: vi.fn(),
}));

const classifierMock = vi.mocked(classifyUrlLocally);
const benignClassification = {
  label: "benign" as const,
  score: 0.99,
  reasons: ["The local URL model classified this link as benign."],
  model: "test-transformer",
};

vi.mock("@/lib/server/signals/dns", () => ({
  runDnsSignal: vi.fn(async () => ({
    subjectType: "hostname",
    addresses: ["93.184.216.34"],
    cnames: [],
    mx: ["mx.example.com"],
    txt: ["v=spf1 include:_spf.example.com ~all"],
    nameservers: ["ns1.example.com"],
    reverseHostnames: [],
    anomalies: [],
    observations: [],
  })),
}));

vi.mock("@/lib/server/signals/ssl", () => ({
  runSslSignal: vi.fn(async () => ({
    protocol: "TLSv1.3",
    available: true,
    validationState: "trusted",
    authorized: true,
    authorizationError: null,
    issuer: "Example CA",
    subject: "example.com",
    validFrom: "2025-01-01T00:00:00.000Z",
    validTo: "2027-01-01T00:00:00.000Z",
    daysRemaining: 240,
    selfSigned: false,
    fingerprint256: "abc123",
    observations: [],
  })),
}));

vi.mock("@/lib/server/signals/redirect-chain", () => ({
  runRedirectSignal: vi.fn(),
}));

const redirectMock = vi.mocked(runRedirectSignal);
const cleanRedirectResult = {
  finalUrl: "https://example.com/",
  totalHops: 1,
  httpsUpgraded: true,
  reachable: true,
  terminalStatus: 200,
  terminalError: null,
  hops: [
    {
      url: "http://example.com/",
      status: 301,
      location: "https://example.com/",
    },
    { url: "https://example.com/", status: 200 },
  ],
  observations: [],
};

beforeEach(() => {
  vi.stubEnv("VIRUSTOTAL_API_KEY", "vt-key");
  vi.stubEnv("GOOGLE_SAFE_BROWSING_API_KEY", "gsb-key");
  vi.stubEnv("URLHAUS_AUTH_KEY", "abuse-ch-key");
  classifierMock.mockReset().mockResolvedValue(benignClassification);
  redirectMock.mockReset().mockResolvedValue(cleanRedirectResult);
});

describe("analysis routes", () => {
  it("streams single analysis events", async () => {
    installAnalyzeHandlers();

    const events = await scanEvents({ url: "example.com" });

    expect(events[0]?.type).toBe("scan_started");
    expect(
      events.filter((event) => event.type === "signal_result"),
    ).toHaveLength(8);
    expect(events.at(-1)?.type).toBe("scan_complete");
  });

  it("treats an RDAP 404 as an honest no-record answer, not an error", async () => {
    installAnalyzeHandlers({ rdapStatus: 404 });

    const events = await scanEvents({ url: "example.com" });
    const completion = events.at(-1);

    expect(completion?.result).toMatchObject({
      signals: {
        whois: {
          status: "success",
          data: {
            available: false,
          },
        },
      },
      metadata: {
        partialFailure: false,
      },
    });
  });

  const redirectsStopped =
    "The redirect probe stopped before the chain was fully followed (time budget exhausted).";
  // Each way a scan can lose coverage: partial, never cached, and complete
  // once the check answers again.
  it.each<{ signal: SignalName; lost: object; failOnce: () => unknown }>([
    {
      signal: "virusTotal",
      lost: { status: "error" },
      failOnce: () =>
        server.use(
          http.get(
            "https://www.virustotal.com/api/v3/urls/:id",
            () => new HttpResponse(null, { status: 503 }),
            { once: true },
          ),
        ),
    },
    {
      signal: "threatFeeds",
      lost: {
        status: "success",
        data: { warnings: ["URLhaus lookup failed with status 503."] },
      },
      failOnce: () =>
        server.use(
          http.post(
            "https://urlhaus-api.abuse.ch/v1/url/",
            () => new HttpResponse(null, { status: 503 }),
            { once: true },
          ),
        ),
    },
    {
      signal: "mlEnsemble",
      lost: {
        status: "success",
        data: {
          transformerModel: null,
          warnings: [
            "The link pattern model was unavailable, so only the structure checks ran.",
          ],
        },
      },
      failOnce: () =>
        classifierMock.mockRejectedValueOnce(new Error("No model.")),
    },
    {
      signal: "redirectChain",
      lost: {
        status: "success",
        data: { reachable: false, terminalError: redirectsStopped },
      },
      failOnce: () =>
        redirectMock.mockResolvedValueOnce({
          ...cleanRedirectResult,
          reachable: false,
          terminalStatus: 302,
          terminalError: redirectsStopped,
          observations: [redirectsStopped],
        }),
    },
    {
      signal: "ssl",
      lost: { status: "success", data: { probeFailed: true } },
      failOnce: () =>
        vi.mocked(runSslSignal).mockResolvedValueOnce({
          protocol: null,
          available: false,
          validationState: "unavailable",
          authorized: false,
          authorizationError: null,
          issuer: null,
          subject: null,
          validFrom: null,
          validTo: null,
          daysRemaining: null,
          selfSigned: false,
          fingerprint256: null,
          observations: ["The TLS probe failed unexpectedly."],
          probeFailed: true,
        }),
    },
  ])(
    "re-runs a scan that lost $signal coverage once it recovers",
    async ({ signal, lost, failOnce }) => {
      installAnalyzeHandlers();
      failOnce();

      const first = await scanEvents({ url: "recovery.example" });
      const second = await scanEvents({ url: "recovery.example" });

      expect(first.at(-1)?.result).toMatchObject({
        signals: { [signal]: lost },
        metadata: { cacheHit: false, partialFailure: true },
      });
      expect(second[0]).toMatchObject({ type: "scan_started", cached: false });
      expect(second.at(-1)?.result).toMatchObject({
        signals: { [signal]: { status: "success" } },
        metadata: { cacheHit: false, partialFailure: false },
      });
    },
  );

  it("loses coverage to an unanswered DNS lookup only when the address is unknown", async () => {
    installAnalyzeHandlers();
    const dnsMock = vi.mocked(runDnsSignal);
    const located = {
      subjectType: "hostname" as const,
      addresses: ["93.184.216.34"],
      cnames: [],
      mx: [],
      txt: [],
      nameservers: [],
      reverseHostnames: [],
      anomalies: [],
      observations: [],
      unanswered: ["MX"],
    };

    // Mail records feed no score: complete, cached, and no hedge.
    dnsMock.mockResolvedValueOnce(located);
    const [first, repeat] = [
      await scanEvents({ url: "mx-timeout.example" }),
      await scanEvents({ url: "mx-timeout.example" }),
    ];
    expect(first.at(-1)?.result).toMatchObject({
      verdict: "safe",
      metadata: { partialFailure: false },
      threatInfo: {
        limitations: [],
        summary: "No check flagged this link.",
      },
    });
    expect(repeat[0]).toMatchObject({ type: "scan_started", cached: true });

    const warning = "The DNS lookup for A records got no answer.";
    dnsMock.mockResolvedValueOnce({
      ...located,
      addresses: [],
      unanswered: ["A"],
      observations: [
        "The DNS lookup failed or timed out, so we couldn't find the hostname's addresses.",
      ],
      warnings: [warning],
    });
    const [missed, rescan] = [
      await scanEvents({ url: "a-timeout.example" }),
      await scanEvents({ url: "a-timeout.example" }),
    ];
    const partial = missed.at(-1)?.result;
    expect(partial?.metadata).toMatchObject({ partialFailure: true });
    expect(partial?.threatInfo?.limitations).toContain(
      `DNS Profile: ${warning}`,
    );
    expect(partial?.threatInfo?.confidenceReasons).toContainEqual(
      expect.stringMatching(/^DNS Profile /),
    );
    expect(rescan[0]).toMatchObject({ type: "scan_started", cached: false });
    expect(rescan.at(-1)?.result).toMatchObject({
      metadata: { cacheHit: false, partialFailure: false },
    });
  });

  it("replays signal_result events and sets cached on cache hits", async () => {
    installAnalyzeHandlers();

    const firstEvents = await scanEvents({ url: "cache-hit.example" });
    const secondEvents = await scanEvents({ url: "cache-hit.example" });

    expect(firstEvents[0]).toMatchObject({
      type: "scan_started",
      cached: false,
    });
    expect(firstEvents.at(-1)?.result).toMatchObject({
      metadata: {
        cacheHit: false,
      },
    });

    expect(secondEvents[0]).toMatchObject({
      type: "scan_started",
      cached: true,
    });
    expect(
      secondEvents.filter((event) => event.type === "signal_result"),
    ).toHaveLength(8);
    expect(secondEvents.at(-1)).toMatchObject({
      type: "scan_complete",
      result: {
        metadata: {
          cacheHit: true,
        },
      },
    });
  });

  it("streams batch analysis events", async () => {
    installAnalyzeHandlers();

    const events = await batchEvents({
      urls: ["example.com", "https://example.org"],
    });

    expect(events[0]?.type).toBe("batch_started");
    expect(events.filter((event) => event.type === "url_started")).toHaveLength(
      2,
    );
    expect(
      events.filter((event) => event.type === "url_complete"),
    ).toHaveLength(2);
    expect(events.at(-1)?.type).toBe("batch_complete");
  });

  it("sends each result just once when the caller requests streamed results", async () => {
    installAnalyzeHandlers();
    const { POST } = await import("@/app/api/analyze/batch/route");
    const urls = ["https://example.com/", "https://example.org/"];
    const response = await POST(
      scanRequest("/api/analyze/batch?results=stream", { urls }),
    );
    const events = await parseNdjsonEvents(response);
    const completed = events.filter((event) => event.type === "url_complete");

    expect(completed.map((event) => event.result?.url).sort()).toEqual(urls);
    expect(events.at(-1)).toEqual({ type: "batch_complete", results: [] });
  });

  describe("server-issued share links", () => {
    const SECRET = "integration-share-secret-0123456789abcdef";

    function expectSignedShare(result: AnalysisResult | undefined) {
      expect(result?.share?.sig).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(
        verifySharePayload(result?.share?.payload, result?.share?.sig),
      ).toBe(true);
      // The payload states exactly the streamed result.
      expect(decodeSharedSnapshot(result?.share?.payload)).toMatchObject({
        url: result?.url,
        verdict: result?.verdict,
      });
    }

    it("dates a cache hit's share by when the evidence was gathered", async () => {
      vi.stubEnv("SHARE_SIGNING_SECRET", SECRET);
      installAnalyzeHandlers();
      // Only the clock is faked; the stream's own timers stay real.
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        const body = { url: "share-checked-at.example" };
        vi.setSystemTime(new Date("2026-10-06T09:00:00.000Z"));
        const first = (await scanEvents(body)).at(-1)?.result;
        vi.setSystemTime(new Date("2026-10-06T09:10:00.000Z"));
        const second = (await scanEvents(body)).at(-1)?.result;

        const checkedAt = first?.metadata?.completedAt;
        expect(checkedAt?.startsWith("2026-10-06T09:00")).toBe(true);
        expect(second?.metadata?.cacheHit).toBe(true);
        // The request finished later; the evidence did not get fresher.
        expect(
          second?.metadata?.completedAt?.startsWith("2026-10-06T09:10"),
        ).toBe(true);
        expect(second?.metadata?.checkedAt).toBe(checkedAt);
        expect(decodeSharedSnapshot(second?.share?.payload)?.capturedAt).toBe(
          checkedAt,
        );
        expectSignedShare(second);
        // Same evidence, same signed statement.
        expect(second?.share).toEqual(first?.share);
      } finally {
        vi.useRealTimers();
      }
    });

    it("signs every batch result", async () => {
      vi.stubEnv("SHARE_SIGNING_SECRET", SECRET);
      installAnalyzeHandlers();

      const events = await batchEvents({
        urls: ["example.com", "https://example.org"],
      });
      const completed = events.filter((event) => event.type === "url_complete");
      expect(completed).toHaveLength(2);
      for (const event of completed) expectSignedShare(event.result);

      const final = events.at(-1);
      expect(final?.type).toBe("batch_complete");
      expect(final?.results).toHaveLength(2);
      for (const result of final?.results ?? []) expectSignedShare(result);
    });
  });

  it.each([
    ["the stream is cancelled", "stream"],
    // The request's own signal can fire first, with the stream still open.
    ["the request is aborted", "request"],
  ])("stops dispatching queued URLs when %s", async (_when, cancelledBy) => {
    vi.resetModules();
    const request = new AbortController();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const runAnalysis = vi.fn(
      (_target: unknown, { signal }: { signal: AbortSignal }) =>
        new Promise<never>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason));
        }),
    );

    vi.doMock("@/lib/server/analyze", async (importOriginal) => {
      const actual =
        await importOriginal<typeof import("@/lib/server/analyze")>();
      return { ...actual, runAnalysis };
    });

    const response = await postBatchAnalyze(
      {
        urls: Array.from(
          { length: 10 },
          (_, index) => `https://batch-${index}.example`,
        ),
      },
      { signal: request.signal },
    );

    await vi.waitFor(() => expect(runAnalysis).toHaveBeenCalledTimes(3));
    if (cancelledBy === "stream") {
      await response.body?.cancel();
      await new Promise((resolve) => setTimeout(resolve, 25));
    } else {
      request.abort(new Error("The request was aborted."));
      const events = await parseNdjsonEvents(response);
      expect(events.at(-1)?.type).toBe("batch_error");
    }

    expect(runAnalysis).toHaveBeenCalledTimes(3);
    // An ordinary cancel is not an internal failure.
    expect(
      errorSpy.mock.calls.filter(([line]) =>
        String(line).includes("batch.failed"),
      ),
    ).toEqual([]);

    errorSpy.mockRestore();
    vi.doUnmock("@/lib/server/analyze");
    vi.resetModules();
  });

  it("keeps the batch stream alive when one URL fails internally", async () => {
    vi.resetModules();
    vi.doMock("@/lib/server/analyze", async (importOriginal) => {
      const actual =
        await importOriginal<typeof import("@/lib/server/analyze")>();
      type RunAnalysis = typeof actual.runAnalysis;

      return {
        ...actual,
        runAnalysis: vi.fn<RunAnalysis>(async (target, options) => {
          if (target.normalizedUrl.includes("bad.example")) {
            throw new Error(
              "Synthetic batch failure. ONNXRuntime WRONGPASS s3cret-token redis://default:s3cret-token@cache.internal",
            );
          }

          return actual.runAnalysis(target, options);
        }),
      };
    });

    installAnalyzeHandlers();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const events = await batchEvents({
      urls: ["example.com", "https://bad.example/test"],
    });
    const logged = errorSpy.mock.calls.map((call) => String(call[0])).join("");
    errorSpy.mockRestore();

    expect(
      events.filter((event) => event.type === "url_complete"),
    ).toHaveLength(2);
    expect(events.at(-1)?.type).toBe("batch_complete");
    const failed = events.find(
      (event) =>
        event.type === "url_complete" && event.url?.includes("bad.example"),
    )?.result;
    expect(failed).toMatchObject({
      verdict: "error",
      metadata: {
        partialFailure: true,
      },
    });
    const serialized = JSON.stringify(failed);
    expect(serialized).toContain("This URL could not be scanned.");
    // The rows stay plain; the result's own scan id is its one reference,
    // and the server log line carries the same id.
    expect(serialized).not.toContain("Reference");
    const failedScanId = failed?.metadata?.scanId;
    expect(failedScanId).toBeTruthy();
    expect(logged).toContain(`"correlationId":"${failedScanId}"`);
    expect(logged).not.toContain("bad.example");
    expect(serialized).not.toContain("Synthetic batch failure");
    expect(serialized).not.toContain("s3cret-token");
    expect(serialized).not.toContain("ONNXRuntime");
    expect(serialized).not.toContain("redis://");

    vi.doUnmock("@/lib/server/analyze");
    vi.resetModules();
  });

  it("returns specific validation errors for a bad URL", async () => {
    const response = await postAnalyze({ url: "ftp://files.example/a" });

    expect(response.status).toBe(400);
    const body = (await response.json()) as {
      error?: { code?: string; message?: string };
    };
    expect(body.error?.code).toBe("invalid_url");
    expect(body.error?.message).toBe(
      "Only web links (http or https) can be checked.",
    );
  });

  it("returns a specific batch-size error", async () => {
    const response = await postBatchAnalyze({ urls: [] });

    expect(response.status).toBe(400);
    const body = (await response.json()) as {
      error?: { code?: string; message?: string };
    };
    expect(body.error?.code).toBe("invalid_batch_size");
    expect(body.error?.message).toContain("between 1 and");
  });

  it("does not stream internal exception text when a scan throws", async () => {
    vi.resetModules();
    const leak =
      "ONNXRuntime failed WRONGPASS s3cret-token redis://default:s3cret-token@cache.internal for https://evil.example/phish";
    vi.doMock("@/lib/server/analyze", async (importOriginal) => {
      const actual =
        await importOriginal<typeof import("@/lib/server/analyze")>();
      return {
        ...actual,
        runAnalysis: vi.fn(async () => {
          throw new Error(leak);
        }),
      };
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const response = await postAnalyze({ url: "https://example.com/" });
      const text = await response.text();

      expect(text).toContain("The scan failed unexpectedly.");
      expect(text).toMatch(/Reference: [0-9a-f-]{36}\./);
      expect(text).not.toContain("s3cret-token");
      expect(text).not.toContain("ONNXRuntime");
      expect(text).not.toContain("WRONGPASS");
      expect(text).not.toContain("redis://");
      expect(text).not.toContain("evil.example");

      const logged = errorSpy.mock.calls
        .map((call) => String(call[0]))
        .join("\n");
      expect(logged).toContain("ONNXRuntime");
      expect(logged).toContain("WRONGPASS");
      expect(logged).not.toContain("redis://");
      expect(logged).not.toContain("https://evil.example/phish");
    } finally {
      errorSpy.mockRestore();
      vi.doUnmock("@/lib/server/analyze");
      vi.resetModules();
    }
  });

  it("keeps a public provider message on the signal and hides internal throws", async () => {
    vi.resetModules();
    const leak =
      "ONNXRuntime failed WRONGPASS s3cret-token redis://default:s3cret-token@cache.internal";
    const provider = vi
      .fn()
      .mockRejectedValueOnce(
        new PublicError(
          "not_configured",
          "VirusTotal API key is not configured.",
        ),
      )
      .mockRejectedValueOnce(new Error(leak));
    vi.doMock("@/lib/server/providers/virustotal", () => ({
      runVirusTotalProvider: provider,
    }));

    try {
      installAnalyzeHandlers();
      const safeResponse = await postAnalyze({ url: "https://example.com/" });
      const safeText = await safeResponse.text();
      expect(safeText).toContain("VirusTotal API key is not configured.");

      // A partial scan is never cached, so the next one asks again.
      const failingResponse = await postAnalyze({
        url: "https://example.com/",
      });
      const failingText = await failingResponse.text();
      expect(failingText).toContain("This check could not be completed.");
      // One reference per result: the row is plain and the scan is marked
      // partial, so the verdict details state the scan id once.
      expect(failingText).not.toContain("Reference");
      expect(failingText).toContain('"partialFailure":true');
      expect(failingText).not.toContain("s3cret-token");
      expect(failingText).not.toContain("ONNXRuntime");
      expect(failingText).not.toContain("redis://");
    } finally {
      vi.doUnmock("@/lib/server/providers/virustotal");
      vi.resetModules();
    }
  });

  it("hides abort reasons on batch_error", async () => {
    const controller = new AbortController();
    controller.abort(
      new Error(
        "redis://default:s3cret-token@cache.internal WRONGPASS ONNXRuntime",
      ),
    );

    const response = await postBatchAnalyze(
      { urls: ["https://example.com/"] },
      { signal: controller.signal },
    );
    const text = await response.text();

    expect(text).toContain("The batch failed unexpectedly.");
    expect(text).toMatch(/Reference: [0-9a-f-]{36}\./);
    expect(text).not.toContain("s3cret-token");
    expect(text).not.toContain("WRONGPASS");
    expect(text).not.toContain("ONNXRuntime");
    expect(text).not.toContain("redis://");
  });
});
