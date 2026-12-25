import { Buffer } from "node:buffer";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runVirusTotalProvider } from "@/lib/server/providers/virustotal";

// Sleeping moves the clock, so the provider's own deadline ends the polling.
vi.mock("node:timers/promises", () => ({
  setTimeout: vi.fn(async (ms: number) => {
    vi.setSystemTime(Date.now() + ms);
  }),
}));

function analysis(status: string, results = {}) {
  return Response.json({
    data: { attributes: { status, stats: { harmless: 2 }, results } },
  });
}

/** Answers for a link VirusTotal has no report on: submitted, then polled. */
function stubUnknownLink(target: string, answer: () => Response) {
  const poll = vi.fn(answer);
  const urlId = Buffer.from(target).toString("base64url");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      switch (String(input)) {
        case `https://www.virustotal.com/api/v3/urls/${urlId}`:
          return new Response(null, { status: 404 });
        case "https://www.virustotal.com/api/v3/urls":
          return Response.json({ data: { id: "analysis-abc" } });
        case "https://www.virustotal.com/api/v3/analyses/analysis-abc":
          return poll();
        default:
          return new Response("unexpected", { status: 500 });
      }
    }),
  );
  return poll;
}

describe("runVirusTotalProvider", () => {
  beforeEach(() => {
    vi.stubEnv("VIRUSTOTAL_API_KEY", "vt-test-key");
    vi.mocked(sleep).mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("polls until the analysis completes, waiting out a 429's Retry-After", async () => {
    const target = "https://malware.example/payload";
    const poll = stubUnknownLink(target, () => analysis("completed"));
    poll.mockReturnValueOnce(analysis("queued")).mockReturnValueOnce(
      // No default delay is 7 s, so only the header can cause it.
      new Response(null, { status: 429, headers: { "retry-after": "7" } }),
    );
    const { signal } = new AbortController();

    const result = await runVirusTotalProvider(target, signal);

    expect(result).toMatchObject({ malicious: 0, harmless: 2 });
    expect(poll).toHaveBeenCalledTimes(3);
    // The scan's own signal, so a cancelled scan stops waiting.
    expect(sleep).toHaveBeenCalledWith(7_000, undefined, { signal });
  });

  it("fails on a report no engine has answered, never reads it as clean", async () => {
    // A link still queued: 200, with no counts yet.
    for (const attributes of [
      {},
      {
        last_analysis_stats: {
          malicious: 0,
          suspicious: 0,
          harmless: 0,
          undetected: 0,
          timeout: 3,
        },
        last_analysis_results: {},
      },
    ]) {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => Response.json({ data: { attributes } })),
      );

      await expect(
        runVirusTotalProvider("https://queued.example/"),
      ).rejects.toThrow("VirusTotal hasn't finished analyzing this link yet.");
    }
  });

  it("says plainly when VirusTotal refuses the address", async () => {
    const target = "https://scrutinix-check.invalid/";
    const urlId = Buffer.from(target).toString("base64url");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
        const u = typeof input === "string" ? input : input.toString();
        return u.includes(`/urls/${urlId}`)
          ? new Response(null, { status: 404 })
          : new Response(null, { status: 400 });
      }),
    );

    await expect(runVirusTotalProvider(target)).rejects.toThrow(
      "VirusTotal doesn't accept this address for analysis.",
    );
  });

  it("drops engines that found nothing from a fresh analysis, as from a report", async () => {
    const target = "https://fresh.example/z";
    stubUnknownLink(target, () =>
      analysis("completed", {
        Alpha: { category: "undetected", result: "unrated" },
        Bravo: { category: "malicious", result: "phishing" },
        Charlie: { category: "harmless", result: "clean" },
      }),
    );

    const result = await runVirusTotalProvider(target);

    expect(result.results).toEqual([
      { engine: "Bravo", category: "malicious", result: "phishing" },
      { engine: "Charlie", category: "harmless", result: "clean" },
    ]);
  });

  it("fails when the analysis is still queued at the deadline", async () => {
    const target = "https://stuck.example/y";
    const poll = stubUnknownLink(target, () => analysis("queued"));

    await expect(runVirusTotalProvider(target)).rejects.toThrow(
      "VirusTotal analysis did not complete before the timeout budget.",
    );
    // 2, 4, 6, 8, 10 and 12 s; another 14 s would pass the 45 s deadline.
    expect(poll).toHaveBeenCalledTimes(6);
  });

  it("reads the URL report in one request, with no domain lookup", async () => {
    const target = "https://evil.example/path";
    const lastAnalysisUnix = 1_750_000_000;

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      void input;
      return Response.json({
        data: {
          attributes: {
            last_analysis_stats: {
              malicious: 4,
              suspicious: 1,
              harmless: 60,
              undetected: 10,
              timeout: 0,
            },
            last_analysis_results: {},
            last_analysis_date: lastAnalysisUnix,
          },
        },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await runVirusTotalProvider(target);

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/urls/");
    expect(result.malicious).toBe(4);
    expect(result.suspicious).toBe(1);
    expect(result.lastAnalysisDate).toBe(
      new Date(lastAnalysisUnix * 1000).toISOString(),
    );
  });
});
