import { lookup } from "node:dns/promises";
import tls from "node:tls";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { RedirectData } from "@/lib/domain/types";
import { getTlsProbeTarget, runSslSignal } from "@/lib/server/signals/ssl";
import { certificateSocket, failingSocket } from "@/tests/fixtures/tls-sockets";

vi.mock("node:dns/promises", () => ({
  lookup: vi.fn(),
}));

const lookupMock = vi.mocked(lookup);

describe("getTlsProbeTarget", () => {
  it.each([
    ["https://15.58.86.110:38376/bin.sh", "15.58.86.110", 38376],
    ["https://[2606:4700:4700::1111]:8443/", "2606:4700:4700::1111", 8443],
    ["https://example.com/path", "example.com", 443],
    // Port 80 answers a TLS hello with plain HTTP, which says nothing.
    ["http://example.com/path", "example.com", 443],
    // The redirect probe targets the URL's literal port; a default here
    // would let one scan mix evidence from two different endpoints.
    ["http://example.test:0/start", "example.test", 0],
    ["https://example.test:0/start", "example.test", 0],
  ])("reads %s at %s port %i", (url, hostname, port) => {
    expect(getTlsProbeTarget(url)).toEqual({ hostname, port });
  });

  it("reads a plain-HTTP link's certificate where its chain reaches HTTPS", () => {
    expect(
      getTlsProbeTarget(
        "http://github.com/",
        chain({
          finalUrl: "https://github.com/",
          hops: [
            {
              url: "http://github.com/",
              status: 301,
              location: "https://github.com/",
            },
            { url: "https://github.com/", status: 200 },
          ],
        }),
      ),
    ).toEqual({ hostname: "github.com", port: 443 });
    // The first HTTPS address, not the last: the certificate the browser
    // meets on the way.
    expect(
      getTlsProbeTarget(
        "http://short.example/x",
        chain({
          finalUrl: "https://landing.example:8443/end",
          hops: [
            {
              url: "http://short.example/x",
              status: 302,
              location: "https://hop.example/y",
            },
            {
              url: "https://hop.example/y",
              status: 302,
              location: "https://landing.example:8443/end",
            },
            { url: "https://landing.example:8443/end", status: 200 },
          ],
        }),
      ),
    ).toEqual({ hostname: "hop.example", port: 443 });
  });

  it("asks the host's own 443 when the chain stays on plain HTTP, as browsers that try HTTPS first do", () => {
    const plain = chain({
      finalUrl: "http://plain.example/",
      hops: [{ url: "http://plain.example/", status: 200 }],
    });
    expect(getTlsProbeTarget("http://plain.example/", plain)).toEqual({
      hostname: "plain.example",
      port: 443,
      offered: true,
    });
    // ":80" is the default port, so it names none.
    expect(getTlsProbeTarget("http://plain.example:80/", plain)).toMatchObject({
      port: 443,
      offered: true,
    });
    // A link that names its own port stays on it: no certificate to read.
    expect(getTlsProbeTarget("http://plain.example:8080/", plain)).toEqual({
      skip: "no-https",
    });
  });

  it("never reads the link's own TLS port once its chain answered on HTTP and stopped", () => {
    // http://origin.example -> http://down.example (refused): origin's
    // 443 was never in the visitor's path.
    expect(
      getTlsProbeTarget(
        "http://origin.example/",
        chain({
          reachable: false,
          terminalStatus: 302,
          terminalError: "The host refused the connection.",
          finalUrl: "http://down.example/",
          hops: [
            {
              url: "http://origin.example/",
              status: 302,
              location: "http://down.example/",
            },
          ],
        }),
      ),
    ).toEqual({ skip: "chain-stopped" });
  });

  it("falls back to the link's own TLS port when the chain never answered", () => {
    const silent = chain({
      reachable: false,
      terminalStatus: null,
      finalUrl: "http://down.example/",
      hops: [],
    });
    expect(getTlsProbeTarget("http://down.example/", silent)).toEqual({
      hostname: "down.example",
      port: 443,
    });
    expect(getTlsProbeTarget("http://down.example:8080/", silent)).toEqual({
      hostname: "down.example",
      port: 8080,
    });
  });

  it("ignores the chain for an https link", () => {
    expect(
      getTlsProbeTarget(
        "https://short.example/",
        chain({ finalUrl: "https://landing.example/" }),
      ),
    ).toEqual({ hostname: "short.example", port: 443 });
  });
});

function chain(overrides: Partial<RedirectData>): RedirectData {
  return {
    finalUrl: "",
    totalHops: 0,
    httpsUpgraded: false,
    reachable: true,
    terminalStatus: 200,
    terminalError: null,
    hops: [],
    observations: [],
    ...overrides,
  };
}

describe("runSslSignal", () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  it("passes resolved port into tls.connect", async () => {
    const connectSpy = vi
      .spyOn(tls, "connect")
      .mockImplementation(failingSocket("ECONNREFUSED"));

    const result = await runSslSignal("https://15.58.86.110:38376/bin.sh");

    expect(connectSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        host: "15.58.86.110",
        port: 38376,
      }),
    );
    expect(result.available).toBe(false);
    expect(result.observations[0]).toContain("38376");
  });

  it("does not return raw TLS exception text", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(tls, "connect").mockImplementation(
      failingSocket(
        new Error(
          "handshake failed for redis://default:s3cret-token@cache.internal ONNXRuntime",
        ),
      ),
    );

    const result = await runSslSignal(
      "https://15.58.86.110:38376/bin.sh",
      undefined,
      "scan-1234",
    );
    const observation = result.observations.join("\n");

    expect(result.available).toBe(false);
    // Lost coverage, not a finding: the scan result becomes partial.
    expect(result.probeFailed).toBe(true);
    expect(observation).toContain("The TLS probe failed unexpectedly.");
    // The result states the scan's reference once; the row stays plain.
    expect(observation).not.toContain("Reference");
    expect(observation).not.toContain("s3cret-token");
    expect(observation).not.toContain("redis://");
    expect(observation).not.toContain("ONNXRuntime");

    const logged = errorSpy.mock.calls.map((call) => String(call[0])).join("");
    expect(logged).toContain('"correlationId":"scan-1234"');
    expect(logged).toContain("ONNXRuntime");
    expect(logged).not.toContain("redis://");
  });

  it("keeps an unexpected failure when the next address only refuses", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    lookupMock.mockResolvedValueOnce([
      { address: "93.184.215.14", family: 4 },
      { address: "2606:4700:4700::1111", family: 6 },
    ] as never);
    const connectSpy = vi
      .spyOn(tls, "connect")
      .mockImplementationOnce(
        failingSocket(new Error("unexpected handshake state")),
      )
      .mockImplementationOnce(failingSocket("ECONNREFUSED"));

    const result = await runSslSignal(
      "https://example.test/",
      undefined,
      "scan-5678",
    );

    expect(connectSpy).toHaveBeenCalledTimes(2);
    expect(result.available).toBe(false);
    // The refusal on the second address must not hide the lost coverage.
    expect(result.probeFailed).toBe(true);
    expect(result.observations.join("\n")).toContain(
      "The TLS probe failed unexpectedly.",
    );
  });

  it("keeps one address's answer when there's no route to the next", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const connectSpy = vi.spyOn(tls, "connect");
    const dualStack = [
      { address: "93.184.215.14", family: 4 },
      { address: "2606:4700:4700::1111", family: 6 },
    ];

    lookupMock.mockResolvedValueOnce(dualStack as never);
    connectSpy
      .mockImplementationOnce(failingSocket("ECONNREFUSED"))
      .mockImplementationOnce(failingSocket("ENETUNREACH"));
    const refused = await runSslSignal("https://example.test/");
    expect(connectSpy).toHaveBeenCalledTimes(2);
    expect(refused.probeFailed).toBeUndefined();
    expect(refused.observations).toEqual([
      "The host refused a TLS connection on port 443.",
    ]);

    // No address could be tried at all: said plainly, as lost coverage.
    lookupMock.mockResolvedValueOnce(dualStack.slice(1) as never);
    connectSpy.mockImplementationOnce(failingSocket("EADDRNOTAVAIL"));
    const unreachable = await runSslSignal("https://example.test/");
    expect(unreachable.probeFailed).toBe(true);
    expect(unreachable.observations).toEqual([
      "Our server had no network route to the host's address.",
    ]);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("sends the server name without a trailing dot", async () => {
    lookupMock.mockResolvedValueOnce([
      { address: "93.184.215.14", family: 4 },
    ] as never);
    const connectSpy = vi
      .spyOn(tls, "connect")
      .mockImplementation(certificateSocket());

    await runSslSignal("https://example.test./");

    expect(connectSpy).toHaveBeenCalledWith(
      expect.objectContaining({ servername: "example.test" }),
    );
  });

  it("reports a certificate whose dates can't be read, instead of throwing", async () => {
    // OpenSSL's text for a malformed notAfter.
    vi.spyOn(tls, "connect").mockImplementation(
      certificateSocket({
        authorizationError: "ERROR_IN_CERT_NOT_AFTER_FIELD",
        certificate: { valid_to: "Bad time value" },
      }),
    );

    expect(await runSslSignal("https://93.184.215.14/")).toMatchObject({
      available: true,
      validationState: "invalid",
      validTo: null,
      daysRemaining: null,
      problem: "The site's certificate isn't trusted.",
    });
  });

  it("counts whole days until a certificate expires", async () => {
    const HOUR = 1000 * 60 * 60;
    for (const [hoursLeft, daysRemaining, observations] of [
      [13 * 24 + 14, 13, ["The certificate expires within the next 14 days."]],
      [14 * 24 + 1, 14, []],
      [-6, -1, []],
    ] as const) {
      vi.spyOn(tls, "connect").mockImplementation(
        certificateSocket({
          certificate: {
            valid_to: new Date(Date.now() + hoursLeft * HOUR).toUTCString(),
          },
        }),
      );
      expect(await runSslSignal("https://93.184.215.14/")).toMatchObject({
        daysRemaining,
        observations,
      });
    }
  });

  it("logs nothing when a server hangs up after presenting its certificate", async () => {
    // A server that requires a client certificate (seen on a real socket).
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(tls, "connect").mockImplementation(
      certificateSocket({
        errorAfter: "ERR_SSL_TLSV13_ALERT_CERTIFICATE_REQUIRED",
      }),
    );

    const result = await runSslSignal("https://93.184.215.14/");
    await new Promise((resolve) => setTimeout(resolve, 5));

    expect(result.available).toBe(true);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("says a plain-HTTP link that stays on HTTP has no certificate when its site offers none", async () => {
    const stays = vi.fn(async () =>
      chain({
        finalUrl: "http://93.184.215.14/",
        hops: [{ url: "http://93.184.215.14/", status: 200 }],
      }),
    );
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    // Nothing on 443, no TLS there, an unexpected failure, or a
    // certificate a browser rejects: browsers fall back to plain HTTP, so
    // none of them is lost coverage.
    for (const answer of [
      failingSocket("ECONNREFUSED"),
      failingSocket("ERR_SSL_WRONG_VERSION_NUMBER"),
      failingSocket("ERR_SOMETHING_ODD"),
      certificateSocket({ authorizationError: "CERT_HAS_EXPIRED" }),
    ]) {
      const connectSpy = vi.spyOn(tls, "connect").mockImplementation(answer);
      const result = await runSslSignal(
        "http://93.184.215.14/",
        undefined,
        "scan-http",
        stays,
      );

      expect(connectSpy).toHaveBeenCalledWith(
        expect.objectContaining({ host: "93.184.215.14", port: 443 }),
      );
      expect(result).toMatchObject({ available: false, noHttps: true });
      expect(result.probeFailed).toBeUndefined();
      expect(result.problem).toBeUndefined();
      expect(result.observations).toEqual([
        "This link never moves to HTTPS, so there's no certificate to check.",
      ]);
      connectSpy.mockRestore();
    }
    expect(stays).toHaveBeenCalledTimes(4);
    errorSpy.mockRestore();

    // A link that names its port: nothing to ask.
    const connectSpy = vi.spyOn(tls, "connect");
    const named = await runSslSignal(
      "http://93.184.215.14:8080/",
      undefined,
      undefined,
      async () =>
        chain({
          finalUrl: "http://93.184.215.14:8080/",
          hops: [{ url: "http://93.184.215.14:8080/", status: 200 }],
        }),
    );
    expect(connectSpy).not.toHaveBeenCalled();
    expect(named).toMatchObject({ available: false, noHttps: true });
  });

  it("reads the certificate a plain-HTTP link's site offers on 443", async () => {
    const connectSpy = vi
      .spyOn(tls, "connect")
      .mockImplementation(certificateSocket());

    const result = await runSslSignal(
      "http://93.184.215.14/",
      undefined,
      undefined,
      async () =>
        chain({
          finalUrl: "http://93.184.215.14/",
          hops: [{ url: "http://93.184.215.14/", status: 200 }],
        }),
    );

    expect(connectSpy).toHaveBeenCalledWith(
      expect.objectContaining({ host: "93.184.215.14", port: 443 }),
    );
    // The link's own host: its certificate, paired with its domain age.
    expect(result).toMatchObject({
      available: true,
      validationState: "trusted",
    });
    expect(result.noHttps).toBeUndefined();
    expect(result.otherSite).toBeUndefined();
    expect(result.observations[0]).toBe(
      "This link stays on plain HTTP; this is the certificate its site presents over HTTPS.",
    );
  });

  it("marks a certificate read on another site as that site's", async () => {
    const upgrade = async () =>
      chain({
        finalUrl: "https://93.184.215.15/",
        hops: [
          {
            url: "http://93.184.215.14/",
            status: 301,
            location: "https://93.184.215.15/",
          },
          { url: "https://93.184.215.15/", status: 200 },
        ],
      });
    const connectSpy = vi
      .spyOn(tls, "connect")
      .mockImplementation(certificateSocket());

    const result = await runSslSignal(
      "http://93.184.215.14/",
      undefined,
      undefined,
      upgrade,
    );

    expect(connectSpy).toHaveBeenCalledWith(
      expect.objectContaining({ host: "93.184.215.15", port: 443 }),
    );
    expect(result.otherSite).toBe("93.184.215.15");
    expect(result.observations[0]).toBe(
      "This is the certificate of 93.184.215.15, where the link moves to HTTPS.",
    );

    // A problem with it is named as that site's.
    connectSpy.mockImplementation(
      certificateSocket({ authorizationError: "CERT_HAS_EXPIRED" }),
    );
    const expired = await runSslSignal(
      "http://93.184.215.14/",
      undefined,
      undefined,
      upgrade,
    );
    expect(expired).toMatchObject({
      otherSite: "93.184.215.15",
      validationState: "invalid",
      problem: "The certificate at 93.184.215.15 has expired.",
    });

    // No certificate read: nothing to attribute.
    connectSpy.mockImplementation(failingSocket("ECONNREFUSED"));
    const refused = await runSslSignal(
      "http://93.184.215.14/",
      undefined,
      undefined,
      upgrade,
    );
    expect(refused.otherSite).toBeUndefined();
    expect(refused.observations).toEqual([
      "The host refused a TLS connection on port 443.",
    ]);
  });

  it("reads nothing when the chain answered on HTTP and stopped short", async () => {
    const connectSpy = vi.spyOn(tls, "connect");

    const result = await runSslSignal(
      "http://93.184.215.14/",
      undefined,
      undefined,
      async () =>
        chain({
          reachable: false,
          terminalStatus: 302,
          finalUrl: "http://93.184.215.16/",
          hops: [
            {
              url: "http://93.184.215.14/",
              status: 302,
              location: "http://93.184.215.16/",
            },
          ],
        }),
    );

    expect(connectSpy).not.toHaveBeenCalled();
    expect(result).toMatchObject({ available: false });
    expect(result.noHttps).toBeUndefined();
    expect(result.probeFailed).toBeUndefined();
    expect(result.observations).toEqual([
      "The redirects stopped before reaching HTTPS, so there was no certificate to read.",
    ]);
  });

  it("words a certificate problem plainly and keeps the code out of every sentence", async () => {
    vi.spyOn(tls, "connect").mockImplementation(
      certificateSocket({ authorizationError: "ERR_TLS_CERT_ALTNAME_INVALID" }),
    );

    const result = await runSslSignal("https://93.184.215.14/");

    expect(result).toMatchObject({
      validationState: "invalid",
      authorizationError: "ERR_TLS_CERT_ALTNAME_INVALID",
      problem: "The site's certificate was issued for a different name.",
    });
    expect(result.observations.join(" ")).not.toMatch(
      /ERR_|CERT_|TLS validation/,
    );
  });

  it.each([
    // Only a certificate that names itself as its issuer is self-signed.
    [undefined, "example", true],
    ["SELF_SIGNED_CERT_IN_CHAIN", "Example CA", false],
  ])(
    "doesn't trust a certificate with the error %s, issued by %s",
    async (authorizationError, issuer, selfSigned) => {
      vi.spyOn(tls, "connect").mockImplementation(
        certificateSocket({
          authorizationError,
          certificate: { issuer: { CN: issuer } },
        }),
      );

      expect(await runSslSignal("https://93.184.215.14/")).toMatchObject({
        validationState: "untrusted",
        authorized: false,
        selfSigned,
      });
    },
  );

  it("reads a plain-HTTP answer on a TLS port as a finding, not a failure", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(tls, "connect").mockImplementation(
      failingSocket("ERR_SSL_WRONG_VERSION_NUMBER"),
    );

    const result = await runSslSignal("https://93.184.215.14:8080/");

    expect(result.available).toBe(false);
    expect(result.probeFailed).toBeUndefined();
    expect(result.observations).toEqual([
      "The host answered on port 8080 without TLS.",
    ]);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("blocks private literal IPs before opening a TLS socket", async () => {
    const connectSpy = vi.spyOn(tls, "connect");

    const result = await runSslSignal("https://127.0.0.1:443/");

    expect(connectSpy).not.toHaveBeenCalled();
    expect(result.available).toBe(false);
    expect(result.observations[0]).toContain("private");
  });

  it("stops during hostname resolution when the scan is cancelled", async () => {
    lookupMock.mockImplementationOnce(() => new Promise(() => {}) as never);
    const connectSpy = vi.spyOn(tls, "connect");
    const controller = new AbortController();

    const pending = runSslSignal("https://example.test/", controller.signal);
    controller.abort();
    const result = await pending;

    expect(connectSpy).not.toHaveBeenCalled();
    expect(result.available).toBe(false);
    expect(result.observations[0]).toContain("cancelled");
  });
});
