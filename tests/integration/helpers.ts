import { http, HttpResponse } from "msw";
import { vi } from "vitest";

import type { AnalysisResult } from "@/lib/domain/types";
import { server } from "@/tests/setup/msw.server";

export interface JsonRequestOptions {
  origin?: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

export interface ParsedStreamEvent {
  type: string;
  cached?: boolean;
  url?: string;
  result?: AnalysisResult;
  results?: AnalysisResult[];
}

export function scanRequest(
  path: string,
  body: unknown,
  options: JsonRequestOptions = {},
): Request {
  return new Request(`${options.origin ?? "http://localhost"}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...options.headers,
    },
    body: JSON.stringify(body),
    ...(options.signal ? { signal: options.signal } : {}),
  });
}

export async function postAnalyze(
  body: unknown,
  options?: JsonRequestOptions,
): Promise<Response> {
  const { POST } = await import("@/app/api/analyze/route");
  return POST(scanRequest("/api/analyze", body, options));
}

export async function postBatchAnalyze(
  body: unknown,
  options?: JsonRequestOptions,
): Promise<Response> {
  const { POST } = await import("@/app/api/analyze/batch/route");
  return POST(scanRequest("/api/analyze/batch", body, options));
}

export async function parseNdjsonEvents(
  response: Response,
): Promise<ParsedStreamEvent[]> {
  const text = await response.text();
  const events =
    text.trim().length === 0
      ? []
      : text
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean)
          .map((line) => JSON.parse(line) as ParsedStreamEvent);

  // Keepalive frames are timing-dependent chatter; assertions target the
  // semantic event stream.
  return events.filter((event) => event.type !== "keepalive");
}

export async function scanEvents(
  body: unknown,
  options?: JsonRequestOptions,
): Promise<ParsedStreamEvent[]> {
  return parseNdjsonEvents(await postAnalyze(body, options));
}

export async function batchEvents(
  body: unknown,
  options?: JsonRequestOptions,
): Promise<ParsedStreamEvent[]> {
  return parseNdjsonEvents(await postBatchAnalyze(body, options));
}

const DEFAULT_RDAP_BODY = {
  handle: "EXAMPLE-1",
  country: "US",
  entities: [
    {
      roles: ["registrar"],
      vcardArray: ["vcard", [["fn", {}, "text", "Example Registrar"]]],
    },
  ],
  events: [
    {
      eventAction: "registration",
      eventDate: "2010-01-01T00:00:00.000Z",
    },
    {
      eventAction: "expiration",
      eventDate: "2030-01-01T00:00:00.000Z",
    },
  ],
};

export interface AnalyzeHandlerOptions {
  rdapBody?: Record<string, unknown>;
  rdapStatus?: number;
  urlhausHostStatuses?: readonly (number | undefined)[];
  urlhausStatuses?: readonly (number | undefined)[];
  virusTotalStatus?: number;
  virusTotalStatuses?: readonly (number | undefined)[];
}

export function installAnalyzeHandlers(options: AnalyzeHandlerOptions = {}) {
  let urlhausHostRequest = 0;
  const urlhausHostLookup = vi.fn(() => {
    const status = options.urlhausHostStatuses?.[urlhausHostRequest];
    urlhausHostRequest += 1;

    return status
      ? new HttpResponse(null, { status })
      : HttpResponse.json({ query_status: "no_results" });
  });
  let urlhausRequest = 0;
  const urlhausLookup = vi.fn(() => {
    const status = options.urlhausStatuses?.[urlhausRequest];
    urlhausRequest += 1;

    return status
      ? new HttpResponse(null, { status })
      : HttpResponse.json({ query_status: "no_results" });
  });
  let virusTotalRequest = 0;
  const virusTotalLookup = vi.fn(() => {
    const status =
      options.virusTotalStatuses?.[virusTotalRequest] ??
      options.virusTotalStatus;
    virusTotalRequest += 1;

    return status
      ? new HttpResponse(null, { status })
      : HttpResponse.json({
          data: {
            attributes: {
              last_analysis_stats: {
                malicious: 0,
                suspicious: 0,
                harmless: 5,
                undetected: 20,
                timeout: 0,
              },
              last_analysis_results: {},
            },
          },
        });
  });

  server.use(
    http.get("https://www.virustotal.com/api/v3/urls/:id", virusTotalLookup),
    http.post("https://safebrowsing.googleapis.com/v4/threatMatches:find", () =>
      HttpResponse.json({ matches: [] }),
    ),
    http.post("https://urlhaus-api.abuse.ch/v1/url/", urlhausLookup),
    http.post("https://urlhaus-api.abuse.ch/v1/host/", urlhausHostLookup),
    http.post("https://threatfox-api.abuse.ch/api/v1/", () =>
      HttpResponse.json({ query_status: "no_result", data: [] }),
    ),
    http.get(
      "https://openphish.com/feed.txt",
      () => new HttpResponse("", { status: 200 }),
    ),
    http.get("https://rdap.org/domain/:hostname", () =>
      options.rdapStatus
        ? new HttpResponse(null, { status: options.rdapStatus })
        : HttpResponse.json(options.rdapBody ?? DEFAULT_RDAP_BODY),
    ),
  );

  return { urlhausHostLookup, urlhausLookup, virusTotalLookup };
}
