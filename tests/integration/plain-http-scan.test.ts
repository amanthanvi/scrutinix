import tls from "node:tls";

import { beforeEach, describe, expect, it, vi } from "vitest";

import type { RedirectData } from "@/lib/domain/types";
import { classifyUrlLocally } from "@/lib/server/ml/local-classifier";
import { runRedirectSignal } from "@/lib/server/signals/redirect-chain";
import {
  installAnalyzeHandlers,
  scanEvents,
} from "@/tests/integration/helpers";
import { certificateSocket, failingSocket } from "@/tests/fixtures/tls-sockets";

/**
 * Plain http:// links through the real `runSslSignal`: only the socket and
 * the address lookup are stubbed.
 */

// The TLS probe's public-address gate resolves the host; keep it offline.
vi.mock("node:dns/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:dns/promises")>()),
  lookup: vi.fn(async () => [{ address: "93.184.216.34", family: 4 }]),
}));

vi.mock("@/lib/server/providers/dnsbl", () => ({
  queryDnsbls: vi.fn(async () => ({
    matches: [],
    warnings: [],
  })),
}));

vi.mock("@/lib/server/ml/local-classifier", () => ({
  classifyUrlLocally: vi.fn(),
}));

vi.mock("@/lib/server/signals/dns", () => ({
  runDnsSignal: vi.fn(async () => ({
    subjectType: "hostname",
    addresses: ["93.184.216.34"],
    cnames: [],
    mx: [],
    txt: [],
    nameservers: [],
    reverseHostnames: [],
    anomalies: [],
    observations: [],
  })),
}));

vi.mock("@/lib/server/signals/redirect-chain", () => ({
  runRedirectSignal: vi.fn(),
}));

const redirectMock = vi.mocked(runRedirectSignal);

beforeEach(() => {
  vi.stubEnv("VIRUSTOTAL_API_KEY", "vt-key");
  vi.stubEnv("GOOGLE_SAFE_BROWSING_API_KEY", "gsb-key");
  vi.stubEnv("URLHAUS_AUTH_KEY", "abuse-ch-key");
  vi.mocked(classifyUrlLocally)
    .mockReset()
    .mockResolvedValue({
      label: "benign",
      score: 0.99,
      reasons: ["The local URL model classified this link as benign."],
      model: "test-transformer",
    });
  redirectMock.mockReset();
  vi.restoreAllMocks();
  installAnalyzeHandlers();
});

describe("plain http:// links", () => {
  it("say a link that stays on HTTP has no certificate when its site offers none, and cache the complete result", async () => {
    // Nothing listens on 443: a browser that tries HTTPS first falls back.
    const connectSpy = stubTls({});
    redirectMock.mockResolvedValue(
      chain("http://plain-http.example/", [
        { url: "http://plain-http.example/", status: 200 },
      ]),
    );

    const first = await scan("http://plain-http.example/");
    const second = await scan("http://plain-http.example/");

    // Port 80 is never asked for a certificate; 443 is asked once (the
    // second scan is a cache hit).
    expect(probesOf(connectSpy, "plain-http.example")).toEqual([443]);
    // One redirect run per scan, shared with the TLS check.
    expect(redirectMock).toHaveBeenCalledTimes(1);
    expect(first.result).toMatchObject({
      verdict: "safe",
      signals: {
        ssl: {
          status: "success",
          data: {
            available: false,
            noHttps: true,
            observations: [
              "This link never moves to HTTPS, so there's no certificate to check.",
            ],
          },
        },
      },
      metadata: { cacheHit: false, partialFailure: false },
    });
    expect(first.result?.signals?.ssl?.data?.probeFailed).toBeUndefined();
    // Nothing reads as lost coverage.
    expect(first.result?.threatInfo?.confidenceReasons).not.toContainEqual(
      expect.stringMatching(/TLS Certificate/),
    );
    expect(first.result?.threatInfo?.limitations).toEqual([]);
    expect(second.cached).toBe(true);
    expect(second.result?.metadata).toMatchObject({ cacheHit: true });
  });

  it("name another site's certificate as its own, never as the link's, and cache the complete result", async () => {
    const connectSpy = stubTls({
      "landing.example": {
        authorizationError: "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
      },
    });
    redirectMock.mockResolvedValue(
      chain("https://landing.example/", [
        {
          url: "http://short.example/",
          status: 301,
          location: "https://landing.example/",
        },
        { url: "https://landing.example/", status: 200 },
      ]),
    );

    const first = await scan("http://short.example/");
    const second = await scan("http://short.example/");

    expect(probesOf(connectSpy, "short.example")).toEqual([]);
    expect(probesOf(connectSpy, "landing.example")).toEqual([443]);
    expect(first.result).toMatchObject({
      signals: {
        ssl: {
          status: "success",
          data: {
            available: true,
            validationState: "warning",
            otherSite: "landing.example",
          },
        },
      },
      metadata: { cacheHit: false, partialFailure: false },
    });
    // The chain-verification note is a limitation; the note naming whose
    // certificate it is isn't.
    expect(first.result?.threatInfo?.limitations).toEqual([
      "TLS Certificate: The certificate chain could not be fully verified from the scanning runtime.",
    ]);
    expect(second.cached).toBe(true);
  });
});

/**
 * The scanned sites' TLS sockets are fake, so a probe never reaches the
 * network: a listed `.example` servername completes the handshake with
 * that certificate, and any other `.example` name is refused at
 * once. The providers' own connections (MSW answers them at the socket)
 * pass through.
 */
function stubTls(answers: Record<string, { authorizationError?: string }>) {
  const realConnect = tls.connect;
  return vi.spyOn(tls, "connect").mockImplementation(((
    ...args: Parameters<typeof tls.connect>
  ) => {
    const servername = (args[0] as tls.ConnectionOptions).servername ?? "";
    if (!servername.endsWith(".example")) {
      return realConnect(...args);
    }
    const answer = answers[servername];
    const open = answer
      ? certificateSocket(answer)
      : failingSocket("ECONNREFUSED");
    return open();
  }) as typeof tls.connect);
}

/** The ports the TLS probe opened to `servername`. */
function probesOf(
  connectSpy: { mock: { calls: unknown[][] } },
  servername: string,
): unknown[] {
  return connectSpy.mock.calls
    .map((call) => call[0] as tls.ConnectionOptions)
    .filter((options) => options?.servername === servername)
    .map((options) => options.port);
}

function chain(finalUrl: string, hops: RedirectData["hops"]): RedirectData {
  return {
    finalUrl,
    totalHops: hops.filter((hop) => hop.location).length,
    httpsUpgraded: finalUrl.startsWith("https:"),
    reachable: true,
    terminalStatus: 200,
    terminalError: null,
    hops,
    observations: [],
  };
}

async function scan(url: string) {
  const events = await scanEvents({ url });
  return {
    cached: events.find((event) => event.type === "scan_started")?.cached,
    result: events.find((event) => event.type === "scan_complete")?.result,
  };
}
