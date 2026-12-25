import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { checkThreatFox } from "@/lib/server/providers/threatfox";

/** ThreatFox answers every search with these IOCs. */
function stubIocs(data: unknown[]) {
  const fetchMock = vi.fn<typeof fetch>(async () =>
    Response.json({ query_status: "ok", data }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("checkThreatFox", () => {
  beforeEach(() => {
    vi.stubEnv("URLHAUS_AUTH_KEY", "abusech-key");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("maps high-confidence IOCs to high-confidence matches", async () => {
    const fetchMock = stubIocs([
      {
        ioc: "http://www.evil.example/payload",
        threat_type: "payload_delivery",
        malware_printable: "AgentTesla",
        confidence_level: 100,
        first_seen: "2026-10-23 07:12:45 UTC",
      },
    ]);

    const outcome = await checkThreatFox("https://www.evil.example/payload");

    const init = fetchMock.mock.calls[0]?.[1];
    expect(new Headers(init?.headers).get("Auth-Key")).toBe("abusech-key");
    // The full hostname, not the registrable domain: a tenant is its own.
    expect(JSON.parse(String(init?.body))).toEqual({
      query: "search_ioc",
      search_term: "www.evil.example",
    });
    expect(outcome.match).toEqual({
      feed: "threatfox",
      matchedUrl: "https://www.evil.example/payload",
      detail:
        "lists this link as an indicator of malware delivery (AgentTesla)",
      confidence: "high",
      matchType: "url",
      listedAt: "2026-10-23T07:12:45.000Z",
    });
  });

  it("leaves listedAt unset when first_seen is missing or malformed", async () => {
    for (const first_seen of [undefined, "yesterday", "2026-13-45 99:00:00"]) {
      stubIocs([
        {
          ioc: "evil.example",
          threat_type: "botnet_cc",
          confidence_level: 90,
          first_seen,
        },
      ]);

      const outcome = await checkThreatFox("https://evil.example/");
      expect(outcome.match).not.toHaveProperty("listedAt");
    }
  });

  it("lets a URL listed elsewhere on a shared host corroborate, never convict", async () => {
    stubIocs([
      {
        ioc: "https://github.com/someone/tool/releases/download/v1/x.exe",
        threat_type: "payload_delivery",
        malware_printable: "Unknown Stealer",
        confidence_level: 100,
      },
    ]);

    const other = await checkThreatFox("https://github.com/vercel/next.js");
    expect(other.match).toEqual({
      feed: "threatfox",
      matchedUrl: "github.com",
      detail:
        "lists another link on this host as an indicator of malware delivery (Unknown Stealer)",
      confidence: "medium",
      matchType: "host",
      listedElsewhereOnHost: true,
    });

    const listed = await checkThreatFox(
      "http://github.com/someone/tool/releases/download/v1/x.exe",
    );
    expect(listed.match).toMatchObject({
      matchType: "url",
      confidence: "high",
    });
  });

  it("keeps C2 URL IOCs visible when a dedicated host's root is scanned", async () => {
    stubIocs([
      {
        ioc: "http://1.2.3.4:8080/gate.php",
        threat_type: "botnet_cc",
        confidence_level: 50,
      },
      {
        ioc: "http://1.2.3.4:8080/panel/",
        threat_type: "botnet_cc",
        confidence_level: 100,
      },
    ]);

    const root = await checkThreatFox("http://1.2.3.4:8080/");
    expect(root.match).toMatchObject({
      matchType: "host",
      confidence: "medium",
    });

    const panel = await checkThreatFox("https://1.2.3.4:8080/panel");
    expect(panel.match).toMatchObject({ matchType: "url", confidence: "high" });
  });

  it("prefers the most confident host IOC and normalizes trailing dots", async () => {
    const fetchMock = stubIocs([
      {
        ioc: "evil.example",
        threat_type: "botnet_cc",
        confidence_level: 50,
      },
      {
        ioc: "evil.example.",
        threat_type: "botnet_cc",
        confidence_level: 100,
      },
    ]);

    const outcome = await checkThreatFox("https://EVIL.example./x");
    expect(outcome.match).toMatchObject({
      matchedUrl: "evil.example",
      matchType: "host",
      confidence: "high",
    });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(
      JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)),
    ).toMatchObject({ search_term: "evil.example" });
  });

  it("does not let a weak exact-URL IOC mask a strong host IOC", async () => {
    stubIocs([
      {
        ioc: "http://evil.example/kit",
        threat_type: "payload_delivery",
        confidence_level: 50,
      },
      {
        ioc: "evil.example",
        threat_type: "botnet_cc",
        confidence_level: 100,
      },
    ]);

    const outcome = await checkThreatFox("https://evil.example/kit");
    expect(outcome.match).toMatchObject({
      matchType: "host",
      confidence: "high",
    });
  });

  it("treats domain and host-root IOCs as host-level indicators", async () => {
    for (const ioc of [
      "evil.example",
      "evil.example:443",
      "http://evil.example/",
    ]) {
      stubIocs([{ ioc, threat_type: "botnet_cc", confidence_level: 90 }]);

      const outcome = await checkThreatFox("https://evil.example/any/path");
      expect(outcome.match, ioc).toMatchObject({
        matchedUrl: "evil.example",
        detail: "lists this host as an indicator of botnet command-and-control",
        confidence: "high",
        matchType: "host",
      });
    }
  });

  it("reads only no_result as no listing, never a refusal sent as 200", async () => {
    const answer = (body: unknown) =>
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => Response.json(body)),
      );

    answer({ query_status: "no_result", data: "Your search did not yield" });
    expect(await checkThreatFox("https://clean.example/")).toEqual({
      match: null,
      warning: null,
    });

    answer({ query_status: "illegal_search_term" });
    expect(await checkThreatFox("https://t.co/abc")).toEqual({
      match: null,
      warning: null,
      observation:
        "ThreatFox can't search for this name, so it wasn't checked there.",
    });

    for (const body of [
      { query_status: "unknown_operation" },
      { query_status: "ok", data: "not a list" },
      {},
      null,
    ]) {
      answer(body);
      await expect(
        checkThreatFox("https://evil.example/"),
        JSON.stringify(body),
      ).rejects.toThrow("ThreatFox didn't accept this lookup.");
    }
  });

  it("matches no other host: a lookalike, a subdomain, or a mention", async () => {
    stubIocs(
      [
        "http://notexample.com/payload",
        "http://example.com.evil.test/payload",
        "http://unrelated.test/?next=example.com",
        "https://sub.example.com/payload",
        "sub.example.com",
      ].map((ioc) => ({
        ioc,
        threat_type: "payload_delivery",
        confidence_level: 80,
      })),
    );

    const outcome = await checkThreatFox("https://example.com/payload");

    expect(outcome.match).toBeNull();
  });

  it("throws on server errors so the caller can count the failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 502 })),
    );

    await expect(checkThreatFox("https://evil.example/")).rejects.toThrow(
      "ThreatFox lookup failed with status 502.",
    );
  });
});
