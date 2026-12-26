import { beforeEach, describe, expect, it, vi } from "vitest";

import { resetEnvForTests } from "@/lib/config/env";
import { PublicError } from "@/lib/domain/public-error";
import { decodeSharedSnapshot } from "@/lib/domain/runtime-safety";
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

// DNSBL lookups ride raw DNS, which MSW cannot intercept; stub them out.
vi.mock("@/lib/server/providers/dnsbl", () => ({
  queryDnsbls: vi.fn(async () => ({
    matches: [],
    warnings: [],
    observations: [],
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
  vi.stubEnv("NODE_ENV", "test");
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

  it("rejects requests without a JSON content type", async () => {
    const { POST } = await import("@/app/api/analyze/route");

    const response = await POST(
      new Request("http://localhost/api/analyze", {
        method: "POST",
        body: JSON.stringify({ url: "example.com" }),
      }),
    );

    expect(response.status).toBe(415);
    const body = (await response.json()) as { error?: { code?: string } };
    expect(body.error?.code).toBe("unsupported_media_type");
  });

  it("rejects cross-origin scan requests", async () => {
    const response = await postAnalyze(
      { url: "example.com" },
      { headers: { origin: "https://evil.example" } },
    );

    expect(response.status).toBe(403);
    const body = (await response.json()) as { error?: { code?: string } };
    expect(body.error?.code).toBe("cross_origin_forbidden");
  });

  it("rejects opaque browser origins", async () => {
    const response = await postAnalyze(
      { url: "example.com" },
      { headers: { origin: "null" } },
    );

    expect(response.status).toBe(403);
    const body = (await response.json()) as { error?: { code?: string } };
    expect(body.error?.code).toBe("cross_origin_forbidden");
  });

  it("allows same-origin scan requests", async () => {
    installAnalyzeHandlers();

    const response = await postAnalyze(
      { url: "example.com" },
      { headers: { origin: "http://localhost" } },
    );

    expect(response.status).toBe(200);
    // Drain the stream so the scan does not keep running into the next test.
    await parseNdjsonEvents(response);
  });

  it("rejects a same-host origin with a different scheme", async () => {
    installAnalyzeHandlers();

    const mismatchedResponse = await postAnalyze(
      { url: "example.com" },
      {
        origin: "https://scrutinix.example",
        headers: {
          host: "scrutinix.example",
          origin: "http://scrutinix.example",
        },
      },
    );

    if (mismatchedResponse.status === 200) {
      await parseNdjsonEvents(mismatchedResponse);
    }
    expect(mismatchedResponse.status).toBe(403);

    const matchingResponse = await postAnalyze(
      { url: "example.com" },
      {
        origin: "https://scrutinix.example",
        headers: {
          host: "scrutinix.example",
          origin: "https://scrutinix.example",
        },
      },
    );

    expect(matchingResponse.status).toBe(200);
    await parseNdjsonEvents(matchingResponse);
  });

  it("matches the browser origin against the Host header, not request.url", async () => {
    installAnalyzeHandlers();

    // Behind `next start`, request.url reports the server's configured
    // hostname (localhost) even when the browser connected via 127.0.0.1.
    const response = await postAnalyze(
      { url: "example.com" },
      {
        headers: {
          // Not the app URL the test setup allows (port 3000).
          host: "127.0.0.1:4000",
          origin: "http://127.0.0.1:4000",
        },
      },
    );

    expect(response.status).toBe(200);
    await parseNdjsonEvents(response);
  });

  it("rejects an origin spoofed through X-Forwarded-Host", async () => {
    installAnalyzeHandlers();

    const response = await postAnalyze(
      { url: "example.com" },
      {
        origin: "https://scrutinix.example",
        headers: {
          host: "scrutinix.example",
          origin: "https://attacker.example",
          "x-forwarded-host": "attacker.example",
        },
      },
    );

    if (response.status === 200) {
      await parseNdjsonEvents(response);
    }
    expect(response.status).toBe(403);
  });

  it("reports RDAP outages as whois signal errors and partial failure", async () => {
    installAnalyzeHandlers({ rdapStatus: 504 });

    const events = await scanEvents({ url: "example.com" });
    const completion = events.at(-1);

    expect(completion?.type).toBe("scan_complete");
    expect(completion?.result).toMatchObject({
      signals: {
        whois: {
          status: "error",
          data: null,
        },
      },
      metadata: {
        partialFailure: true,
      },
    });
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

  it("re-runs partial-failure results so recovered providers can contribute", async () => {
    const { virusTotalLookup } = installAnalyzeHandlers({
      virusTotalStatuses: [503, undefined],
    });

    const firstEvents = await scanEvents({ url: "partial.example" });
    const secondEvents = await scanEvents({ url: "partial.example" });
    const firstCompletion = firstEvents.at(-1);
    const secondCompletion = secondEvents.at(-1);

    expect(firstCompletion?.result).toMatchObject({
      signals: {
        virusTotal: {
          status: "error",
        },
      },
      metadata: {
        cacheHit: false,
        partialFailure: true,
      },
    });
    expect(secondEvents[0]).toMatchObject({
      type: "scan_started",
      cached: false,
    });
    expect(secondCompletion?.result).toMatchObject({
      signals: {
        virusTotal: {
          status: "success",
        },
      },
      metadata: {
        cacheHit: false,
        partialFailure: false,
      },
    });
    expect(virusTotalLookup).toHaveBeenCalledTimes(2);
    expect(
      secondEvents.filter((event) => event.type === "signal_result"),
    ).toHaveLength(8);
  });

  it("re-runs warning-degraded threat-feed results after a source recovers", async () => {
    const { urlhausLookup } = installAnalyzeHandlers({
      urlhausStatuses: [503, undefined],
    });

    const firstEvents = await scanEvents({ url: "feed-recovery.example" });
    const secondEvents = await scanEvents({ url: "feed-recovery.example" });

    expect(firstEvents.at(-1)?.result).toMatchObject({
      signals: {
        threatFeeds: {
          status: "success",
          data: { warnings: ["URLhaus lookup failed with status 503."] },
        },
      },
      metadata: { cacheHit: false, partialFailure: true },
    });
    expect(secondEvents[0]).toMatchObject({
      type: "scan_started",
      cached: false,
    });
    expect(secondEvents.at(-1)?.result).toMatchObject({
      signals: {
        threatFeeds: { status: "success", data: { warnings: [] } },
      },
      metadata: { cacheHit: false, partialFailure: false },
    });
    expect(urlhausLookup).toHaveBeenCalledTimes(2);
  });

  it("re-runs results after the URLhaus host fallback recovers", async () => {
    const { urlhausHostLookup } = installAnalyzeHandlers({
      urlhausHostStatuses: [503, undefined],
    });

    const firstEvents = await scanEvents({ url: "host-feed-recovery.example" });
    const secondEvents = await scanEvents({
      url: "host-feed-recovery.example",
    });

    expect(firstEvents.at(-1)?.result).toMatchObject({
      signals: {
        threatFeeds: {
          status: "success",
          data: {
            warnings: ["URLhaus host lookup failed with status 503."],
          },
        },
      },
      metadata: { cacheHit: false, partialFailure: true },
    });
    expect(secondEvents[0]).toMatchObject({
      type: "scan_started",
      cached: false,
    });
    expect(secondEvents.at(-1)?.result).toMatchObject({
      signals: {
        threatFeeds: { status: "success", data: { warnings: [] } },
      },
      metadata: { cacheHit: false, partialFailure: false },
    });
    expect(urlhausHostLookup).toHaveBeenCalledTimes(2);
  });

  it("re-runs lexical-fallback results after the local classifier recovers", async () => {
    installAnalyzeHandlers();
    classifierMock
      .mockRejectedValueOnce(new Error("Classifier unavailable."))
      .mockResolvedValue(benignClassification);

    const firstEvents = await scanEvents({
      url: "classifier-recovery.example",
    });
    const secondEvents = await scanEvents({
      url: "classifier-recovery.example",
    });

    expect(firstEvents.at(-1)?.result).toMatchObject({
      signals: {
        mlEnsemble: {
          status: "success",
          data: {
            transformerModel: null,
            warnings: [
              "The link pattern model was unavailable, so only the structure checks ran.",
            ],
          },
        },
      },
      metadata: { cacheHit: false, partialFailure: true },
    });
    expect(secondEvents[0]).toMatchObject({
      type: "scan_started",
      cached: false,
    });
    expect(secondEvents.at(-1)?.result).toMatchObject({
      signals: {
        mlEnsemble: {
          status: "success",
          data: { warnings: [] },
        },
      },
      metadata: { cacheHit: false, partialFailure: false },
    });
    expect(classifierMock).toHaveBeenCalledTimes(2);
  });

  it("re-runs incomplete redirect results after the chain recovers", async () => {
    installAnalyzeHandlers();
    const terminalError =
      "The redirect probe stopped before the chain was fully followed (time budget exhausted).";
    redirectMock
      .mockResolvedValueOnce({
        ...cleanRedirectResult,
        finalUrl: "http://redirect-recovery.example/",
        reachable: false,
        terminalStatus: 302,
        terminalError,
        hops: [
          {
            url: "http://redirect-recovery.example/",
            status: 302,
            location: "https://landing.example/",
          },
        ],
        observations: [terminalError],
      })
      .mockResolvedValueOnce(cleanRedirectResult);

    const firstEvents = await scanEvents({ url: "redirect-recovery.example" });
    const secondEvents = await scanEvents({ url: "redirect-recovery.example" });

    expect(firstEvents.at(-1)?.result).toMatchObject({
      signals: {
        redirectChain: {
          status: "success",
          data: { reachable: false, terminalError },
        },
      },
      metadata: { cacheHit: false, partialFailure: true },
    });
    expect(secondEvents[0]).toMatchObject({
      type: "scan_started",
      cached: false,
    });
    expect(secondEvents.at(-1)?.result).toMatchObject({
      signals: {
        redirectChain: {
          status: "success",
          data: { reachable: true, terminalError: null },
        },
      },
      metadata: { cacheHit: false, partialFailure: false },
    });
    expect(redirectMock).toHaveBeenCalledTimes(2);
  });

  it("treats an unexpected TLS probe failure as lost coverage, never cached", async () => {
    installAnalyzeHandlers();
    const sslMock = vi.mocked(runSslSignal);
    sslMock.mockResolvedValueOnce({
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
    });

    const firstEvents = await scanEvents({ url: "tls-probe-failure.example" });
    const secondEvents = await scanEvents({ url: "tls-probe-failure.example" });

    // Partial: the details show the scan's reference, and the cache skips it.
    expect(firstEvents.at(-1)?.result).toMatchObject({
      signals: { ssl: { status: "success", data: { probeFailed: true } } },
      metadata: { cacheHit: false, partialFailure: true },
    });
    expect(secondEvents[0]).toMatchObject({
      type: "scan_started",
      cached: false,
    });
    expect(secondEvents.at(-1)?.result).toMatchObject({
      metadata: { cacheHit: false, partialFailure: false },
    });
  });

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

    function expectSignedShare(
      result:
        | {
            url?: string;
            verdict?: string;
            share?: { payload?: string; sig?: string };
          }
        | undefined,
    ) {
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

    it("signs every completed single scan, cache hits included", async () => {
      vi.stubEnv("SHARE_SIGNING_SECRET", SECRET);
      resetEnvForTests();
      installAnalyzeHandlers();

      const body = { url: "share-signing.example" };
      const first = await scanEvents(body);
      const second = await scanEvents(body);

      expect(first.at(-1)?.type).toBe("scan_complete");
      expectSignedShare(first.at(-1)?.result);
      expect(second.at(-1)?.result?.metadata?.cacheHit).toBe(true);
      expectSignedShare(second.at(-1)?.result);
    });

    it("dates a cache hit's share by when the evidence was gathered", async () => {
      vi.stubEnv("SHARE_SIGNING_SECRET", SECRET);
      resetEnvForTests();
      const { POST } = await import("@/app/api/analyze/route");
      installAnalyzeHandlers();
      // Only the clock is faked; the stream's own timers stay real.
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        const body = { url: "share-checked-at.example" };
        vi.setSystemTime(new Date("2026-10-06T09:00:00.000Z"));
        const first = (
          await parseNdjsonEvents(await POST(scanRequest("/api/analyze", body)))
        ).at(-1)?.result;
        vi.setSystemTime(new Date("2026-10-06T09:10:00.000Z"));
        const second = (
          await parseNdjsonEvents(await POST(scanRequest("/api/analyze", body)))
        ).at(-1)?.result;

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
      resetEnvForTests();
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
      for (const result of final?.results ?? []) {
        expect(
          verifySharePayload(result.share?.payload, result.share?.sig),
        ).toBe(true);
      }
    });

    it("issues an unsigned share when no secret is configured", async () => {
      vi.stubEnv("SHARE_SIGNING_SECRET", "");
      resetEnvForTests();
      installAnalyzeHandlers();

      const events = await scanEvents({ url: "unsigned.example" });
      const share = events.at(-1)?.result?.share;
      expect(decodeSharedSnapshot(share?.payload)).not.toBeNull();
      expect(share?.sig).toBeUndefined();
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
      async (
        _target: unknown,
        options: { signal: AbortSignal },
      ): Promise<never> => {
        await new Promise<never>((_resolve, reject) => {
          if (options.signal.aborted) {
            reject(options.signal.reason);
            return;
          }

          options.signal.addEventListener(
            "abort",
            () => reject(options.signal.reason),
            { once: true },
          );
        });

        throw new Error("unreachable");
      },
    );

    vi.doMock("@/lib/server/analyze", async (importOriginal) => {
      const actual =
        await importOriginal<typeof import("@/lib/server/analyze")>();
      return { ...actual, runAnalysis };
    });

    const { POST } = await import("@/app/api/analyze/batch/route");
    const response = await POST(
      scanRequest(
        "/api/analyze/batch",
        {
          urls: Array.from(
            { length: 10 },
            (_, index) => `https://batch-${index}.example`,
          ),
        },
        { signal: request.signal },
      ),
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

    const { POST } = await import("@/app/api/analyze/batch/route");
    installAnalyzeHandlers();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await POST(
      scanRequest("/api/analyze/batch", {
        urls: ["example.com", "https://bad.example/test"],
      }),
    );

    const events = await parseNdjsonEvents(response);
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
      const { POST } = await import("@/app/api/analyze/route");
      const response = await POST(
        scanRequest("/api/analyze", { url: "https://example.com/" }),
      );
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
      const { POST } = await import("@/app/api/analyze/route");
      installAnalyzeHandlers();
      const safeResponse = await POST(
        scanRequest("/api/analyze", { url: "https://example.com/" }),
      );
      const safeText = await safeResponse.text();
      expect(safeText).toContain("VirusTotal API key is not configured.");
      expect(safeText).not.toContain(leak);

      vi.resetModules();
      vi.doMock("@/lib/server/providers/virustotal", () => ({
        runVirusTotalProvider: vi.fn(async () => {
          throw new Error(leak);
        }),
      }));
      const { POST: failingPost } = await import("@/app/api/analyze/route");
      installAnalyzeHandlers();
      const failingResponse = await failingPost(
        scanRequest("/api/analyze", { url: "https://example.com/" }),
      );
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
    const { POST } = await import("@/app/api/analyze/batch/route");
    const controller = new AbortController();
    controller.abort(
      new Error(
        "redis://default:s3cret-token@cache.internal WRONGPASS ONNXRuntime",
      ),
    );

    const response = await POST(
      scanRequest(
        "/api/analyze/batch",
        { urls: ["https://example.com/"] },
        { signal: controller.signal },
      ),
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
