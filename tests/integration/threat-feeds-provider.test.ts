import { http, HttpResponse, type HttpResponseResolver } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { queryDnsbls } from "@/lib/server/providers/dnsbl";
import {
  runThreatFeedsProvider,
  URLHAUS_NO_LISTING_OBSERVATION,
} from "@/lib/server/providers/threat-feeds";
import { server } from "@/tests/setup/msw.server";

// DNSBL lookups ride raw DNS, which MSW cannot intercept; stub them out.
vi.mock("@/lib/server/providers/dnsbl", () => ({
  queryDnsbls: vi.fn(async () => ({
    matches: [],
    warnings: [],
    observations: [],
    answered: true,
  })),
}));

beforeEach(() => {
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("URLHAUS_AUTH_KEY", "urlhaus-key");
  vi.mocked(queryDnsbls).mockResolvedValue({
    matches: [],
    warnings: [],
    observations: [],
    answered: true,
  });
});

interface ThreatFeedOverrides {
  urlhausUrl?: HttpResponseResolver;
  urlhausHost?: HttpResponseResolver;
  openphish?: HttpResponseResolver;
  threatfox?: HttpResponseResolver;
}

function stubThreatFeeds(overrides: ThreatFeedOverrides = {}) {
  server.use(
    http.post(
      "https://urlhaus-api.abuse.ch/v1/url/",
      overrides.urlhausUrl ??
        (() => HttpResponse.json({ query_status: "no_results" })),
    ),
    http.post(
      "https://urlhaus-api.abuse.ch/v1/host/",
      overrides.urlhausHost ??
        (() => HttpResponse.json({ query_status: "no_results" })),
    ),
    http.get(
      "https://openphish.com/feed.txt",
      overrides.openphish ?? (() => new HttpResponse("", { status: 200 })),
    ),
    http.post(
      "https://threatfox-api.abuse.ch/api/v1/",
      overrides.threatfox ??
        (() => HttpResponse.json({ query_status: "no_result" })),
    ),
  );
}

describe("threat feed provider", () => {
  it("uses the documented URLhaus header and the OpenPhish community feed", async () => {
    let urlhausHeader: string | null = null;

    stubThreatFeeds({
      urlhausUrl: ({ request }) => {
        urlhausHeader = request.headers.get("Auth-Key");
        return HttpResponse.json({ query_status: "no_results" });
      },
      openphish: () =>
        new HttpResponse("https://example.com/\nhttps://login.example/\n", {
          status: 200,
        }),
    });

    const result = await runThreatFeedsProvider("https://example.com/");

    expect(urlhausHeader).toBe("urlhaus-key");
    expect(result.warnings).toEqual([]);
    expect(result.observations).toEqual([URLHAUS_NO_LISTING_OBSERVATION]);
    expect(result.matches).toEqual([
      {
        feed: "openphish",
        matchedUrl: "https://example.com",
        detail: "lists this exact link as phishing",
        confidence: "high",
        matchType: "url",
      },
    ]);
  });

  it("keeps the URLhaus listing date for an exact match", async () => {
    stubThreatFeeds({
      urlhausUrl: () =>
        HttpResponse.json({
          query_status: "ok",
          threat: "malware_download",
          url_status: "online",
          date_added: "2026-10-23 07:12:45 UTC",
        }),
    });

    const result = await runThreatFeedsProvider("https://evil.example/x.exe");

    expect(result.matches).toContainEqual(
      expect.objectContaining({
        feed: "urlhaus",
        detail: "lists this link as a malware download",
        listedAt: "2026-10-23T07:12:45.000Z",
      }),
    );
  });

  it.each([
    ["malware_download", "online", "lists this link as a malware download"],
    [null, "online", "lists this link as malware (online)"],
    [null, null, "lists this link as malware"],
  ])(
    "words an exact URLhaus listing (threat %s, status %s) as a clause",
    async (threat, url_status, detail) => {
      stubThreatFeeds({
        urlhausUrl: () =>
          HttpResponse.json({ query_status: "ok", threat, url_status }),
      });

      const result = await runThreatFeedsProvider("https://evil.example/x");

      expect(result.matches.map((match) => match.detail)).toEqual([detail]);
    },
  );

  it("falls back to URLhaus host-level listings when the exact URL is unknown", async () => {
    stubThreatFeeds({
      urlhausHost: () =>
        HttpResponse.json({ query_status: "ok", url_count: 12 }),
    });

    const result = await runThreatFeedsProvider("https://bad-host.example/x");

    expect(result.matches).toContainEqual({
      feed: "urlhaus",
      matchedUrl: "bad-host.example",
      detail: "lists 12 malware links on this host",
      confidence: "medium",
      matchType: "host",
    });
    // A host-level hit replaces the "no listing" note.
    expect(result.observations).toEqual([]);
  });

  it("does not score host-level listings on a shared platform", async () => {
    const listed = "https://github.com/someone/tool/releases/download/v1/x.exe";
    stubThreatFeeds({
      urlhausUrl: async ({ request }) => {
        const body = new URLSearchParams(await request.text());
        return HttpResponse.json(
          body.get("url") === listed
            ? { query_status: "ok", threat: "malware_download" }
            : { query_status: "no_results" },
        );
      },
      urlhausHost: () =>
        HttpResponse.json({ query_status: "ok", url_count: 8006 }),
      threatfox: () =>
        HttpResponse.json({
          query_status: "ok",
          data: [
            {
              ioc: listed,
              threat_type: "payload_delivery",
              confidence_level: 100,
            },
          ],
        }),
    });

    const repo = await runThreatFeedsProvider(
      "https://github.com/vercel/next.js",
    );
    expect(repo.matches).toEqual([]);
    expect(repo.observations).toContainEqual(
      expect.stringContaining(
        "github.com is a shared platform, so this host-level listing is not counted against this link: URLhaus lists",
      ),
    );

    expect(repo.sharedPlatformListingsIgnored).toBe(true);

    // Exact listings on the platform still convict.
    const release = await runThreatFeedsProvider(listed);
    expect(
      release.matches.map((match) => [match.feed, match.matchType]),
    ).toEqual([
      ["urlhaus", "url"],
      ["threatfox", "url"],
    ]);
  });

  it("sets aside DNSBL listings of a shared platform's domain", async () => {
    vi.mocked(queryDnsbls).mockResolvedValue({
      matches: [
        {
          feed: "spamhaus-dbl",
          matchedUrl: "bit.ly",
          detail: "listed by Spamhaus DBL as an abused legitimate domain",
          confidence: "medium",
          matchType: "host",
        },
      ],
      warnings: [],
      observations: [],
      answered: true,
    });
    stubThreatFeeds();

    const result = await runThreatFeedsProvider("https://bit.ly/3abcXYZ");

    expect(result.matches).toEqual([]);
    expect(result.sharedPlatformListingsIgnored).toBe(true);
    expect(result.observations).toContainEqual(
      expect.stringContaining("bit.ly is a shared platform"),
    );
  });

  it("warns when the URLhaus host fallback returns an HTTP error", async () => {
    stubThreatFeeds({
      urlhausHost: () => new HttpResponse(null, { status: 503 }),
    });

    const result = await runThreatFeedsProvider("https://example.com/");

    expect(result.warnings).toContain(
      "URLhaus host lookup failed with status 503.",
    );
    expect(result.observations).not.toContain(URLHAUS_NO_LISTING_OBSERVATION);
  });

  it("warns when the URLhaus host fallback has a network failure", async () => {
    stubThreatFeeds({
      urlhausHost: () => HttpResponse.error(),
    });

    const result = await runThreatFeedsProvider("https://example.com/");

    const warnings = result.warnings.join("\n");
    expect(warnings).not.toContain("Failed to fetch");
    expect(warnings).not.toContain("fetch failed");
    // A plain sentence: the scan's reference is shown once per result.
    expect(result.warnings).toContain("URLhaus lookup failed.");
    expect(result.observations).not.toContain(URLHAUS_NO_LISTING_OBSERVATION);
  });

  it("surfaces ThreatFox IOC matches for the registrable domain", async () => {
    stubThreatFeeds({
      threatfox: () =>
        HttpResponse.json({
          query_status: "ok",
          data: [
            {
              ioc: "evil.example",
              threat_type: "botnet_cc",
              malware_printable: "Cobalt Strike",
              confidence_level: 90,
            },
          ],
        }),
    });

    const result = await runThreatFeedsProvider("https://evil.example/path");

    expect(result.matches).toContainEqual({
      feed: "threatfox",
      matchedUrl: "evil.example",
      detail:
        "lists this host as an indicator of botnet command-and-control (Cobalt Strike)",
      confidence: "high",
      matchType: "host",
    });
  });

  it("does not promote a sibling ThreatFox IOC to the scanned host", async () => {
    let searchTerm: string | null = null;
    stubThreatFeeds({
      threatfox: async ({ request }) => {
        const body = (await request.json()) as { search_term?: string };
        searchTerm = body.search_term ?? null;
        return HttpResponse.json({
          query_status: "ok",
          data: [
            {
              ioc: "malware.example.com",
              threat_type: "payload_delivery",
              confidence_level: 100,
            },
          ],
        });
      },
    });

    const result = await runThreatFeedsProvider("https://www.example.com/");

    expect(searchTerm).toBe("www.example.com");
    expect(result.matches.some((match) => match.feed === "threatfox")).toBe(
      false,
    );
  });

  it("marks ThreatFox coverage incomplete when no auth key is configured", async () => {
    vi.stubEnv("URLHAUS_AUTH_KEY", "");

    stubThreatFeeds();

    const result = await runThreatFeedsProvider("https://example.com/");

    expect(result.warnings).toContain(
      "ThreatFox lookup skipped: no abuse.ch Auth-Key is configured.",
    );
  });

  it("merges DNSBL matches into the feed results", async () => {
    vi.mocked(queryDnsbls).mockResolvedValue({
      matches: [
        {
          feed: "spamhaus-dbl",
          matchedUrl: "evil.example",
          detail: "listed as a phishing domain by Spamhaus DBL",
          confidence: "high",
          matchType: "host",
        },
      ],
      warnings: [],
      observations: [],
      answered: true,
    });

    stubThreatFeeds();

    const result = await runThreatFeedsProvider("https://evil.example/");

    expect(result.matches).toContainEqual(
      expect.objectContaining({ feed: "spamhaus-dbl", confidence: "high" }),
    );
    expect(queryDnsbls).toHaveBeenCalledWith("evil.example");
  });

  it("propagates unavailable DNSBL coverage as a warning", async () => {
    vi.mocked(queryDnsbls).mockResolvedValue({
      matches: [],
      warnings: [
        "Spamhaus DBL lookups are unavailable from this runtime's DNS resolver.",
      ],
      observations: [],
      answered: true,
    });

    stubThreatFeeds();

    const result = await runThreatFeedsProvider("https://example.com/");

    expect(result.warnings).toContainEqual(
      expect.stringContaining("Spamhaus DBL lookups are unavailable"),
    );
  });

  it("fails the signal only when no feed answered", async () => {
    // As the real blocklist provider reports it: warnings, not a rejection.
    const blocklists = (answered: boolean) =>
      vi.mocked(queryDnsbls).mockResolvedValue({
        matches: [],
        warnings: [
          "Spamhaus DBL lookups are unavailable from this runtime's DNS resolver.",
          "SURBL lookups are unavailable from this runtime's DNS resolver.",
        ],
        observations: [],
        answered,
      });
    const failing = {
      urlhausUrl: () =>
        HttpResponse.json({ error: "Unauthorized" }, { status: 401 }),
      openphish: () => new HttpResponse("", { status: 503 }),
      threatfox: () => new HttpResponse("", { status: 500 }),
    };

    blocklists(false);
    stubThreatFeeds(failing);
    await expect(
      runThreatFeedsProvider("https://example.com/"),
    ).rejects.toThrow("All threat-feed lookups failed.");

    // A name ThreatFox can't search is no answer either.
    stubThreatFeeds({
      ...failing,
      threatfox: () =>
        HttpResponse.json({ query_status: "illegal_search_term" }),
    });
    await expect(runThreatFeedsProvider("https://t.co/x")).rejects.toThrow(
      "All threat-feed lookups failed.",
    );

    // Any one answer keeps the check: a blocklist, then ThreatFox.
    blocklists(true);
    stubThreatFeeds(failing);
    await expect(
      runThreatFeedsProvider("https://example.com/"),
    ).resolves.toMatchObject({ matches: [] });
    blocklists(false);
    stubThreatFeeds({ ...failing, threatfox: undefined });
    await expect(
      runThreatFeedsProvider("https://example.com/"),
    ).resolves.toMatchObject({ matches: [] });
  });

  it("notes a name ThreatFox can't search, without calling it lost coverage", async () => {
    stubThreatFeeds({
      threatfox: () =>
        HttpResponse.json({ query_status: "illegal_search_term" }),
    });

    const result = await runThreatFeedsProvider("https://t.co/x");

    expect(result.warnings).toEqual([]);
    expect(result.observations).toContain(
      "ThreatFox can't search for this name, so it wasn't checked there.",
    );
  });

  it("warns when URLhaus refuses a query with a 200 answer", async () => {
    for (const overrides of [
      {
        urlhausUrl: () => HttpResponse.json({ query_status: "invalid_url" }),
      },
      {
        urlhausHost: () => HttpResponse.json({ query_status: "invalid_host" }),
      },
    ]) {
      stubThreatFeeds(overrides);
      const result = await runThreatFeedsProvider("https://example.com/");
      expect(result.warnings).toEqual(["URLhaus didn't accept this lookup."]);
      expect(result.observations).toEqual([]);
    }
  });

  it("asks URLhaus about the host without a trailing dot", async () => {
    const asked: Array<string | null> = [];
    stubThreatFeeds({
      urlhausUrl: async ({ request }) => {
        asked.push(new URLSearchParams(await request.text()).get("url"));
        return HttpResponse.json({ query_status: "no_results" });
      },
      urlhausHost: async ({ request }) => {
        asked.push(new URLSearchParams(await request.text()).get("host"));
        return HttpResponse.json({ query_status: "ok", url_count: 3 });
      },
    });

    const result = await runThreatFeedsProvider("https://listed.example./x");

    expect(asked).toEqual(["https://listed.example/x", "listed.example"]);
    expect(result.matches).toEqual([
      expect.objectContaining({
        feed: "urlhaus",
        matchedUrl: "listed.example",
      }),
    ]);
  });

  it("checks an IPv6 link without a host lookup URLhaus can't answer", async () => {
    const hostLookup = vi.fn(() =>
      HttpResponse.json({ query_status: "invalid_host" }),
    );
    stubThreatFeeds({ urlhausHost: hostLookup });

    const result = await runThreatFeedsProvider(
      "https://[2606:4700:4700::1111]/",
    );

    expect(hostLookup).not.toHaveBeenCalled();
    expect(result.warnings).toEqual([]);
  });

  it("names the feed that timed out", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      stubThreatFeeds({ threatfox: () => new Promise<never>(() => {}) });
      const pending = runThreatFeedsProvider("https://example.com/");
      await vi.advanceTimersByTimeAsync(5_000);

      expect((await pending).warnings).toEqual([
        "ThreatFox: Timed out after 5000ms.",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("logs nothing when the scan is cancelled", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const gone = new Error("The client disconnected.");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(gone);

    const result = await runThreatFeedsProvider(
      "https://example.com/",
      AbortSignal.abort(gone),
    );

    expect(result.warnings).toContain("ThreatFox lookup failed.");
    expect(errorSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
    errorSpy.mockRestore();
  });

  it("stays successful when only some feed sources fail", async () => {
    stubThreatFeeds({
      urlhausUrl: () =>
        HttpResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const result = await runThreatFeedsProvider("https://example.com/");

    expect(result.matches).toEqual([]);
    expect(result.warnings).toContain("URLhaus lookup failed with status 401.");
  });
});
