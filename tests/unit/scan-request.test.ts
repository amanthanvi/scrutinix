import { describe, expect, it } from "vitest";

import {
  parseScanRequest,
  type ScanRequestOutcome,
} from "@/lib/server/scan-request";

describe("parseScanRequest content types", () => {
  it.each([
    ["application/json; charset=utf-8", null],
    ["application/jsonx", "unsupported_media_type"],
  ])("answers %s with the error %s", async (contentType, code) => {
    const outcome = await parseScanRequest(
      new Request("https://scrutinix.test/api/analyze", {
        method: "POST",
        headers: { "content-type": contentType },
        body: JSON.stringify({ url: "https://example.com/" }),
      }),
      "single",
    );

    expect(await refusal(outcome)).toEqual(code && [415, code]);
  });
});

describe("parseScanRequest origins", () => {
  const SITE = "https://scrutinix.example";

  it.each<[string, string, Record<string, string>, boolean]>([
    ["another site", SITE, { origin: "https://evil.example" }, false],
    ["an opaque origin", SITE, { origin: "null" }, false],
    [
      "its own host on another scheme",
      SITE,
      { host: "scrutinix.example", origin: "http://scrutinix.example" },
      false,
    ],
    [
      "a site named only in X-Forwarded-Host",
      SITE,
      {
        host: "scrutinix.example",
        origin: "https://attacker.example",
        "x-forwarded-host": "attacker.example",
      },
      false,
    ],
    ["its own origin", SITE, { origin: SITE }, true],
    // Behind `next start`, request.url reports the server's configured
    // hostname (localhost) even when the browser connected via 127.0.0.1.
    // Not the app URL the test setup allows (port 3000).
    [
      "the origin its Host header names",
      "http://localhost",
      { host: "127.0.0.1:4000", origin: "http://127.0.0.1:4000" },
      true,
    ],
  ])("judges a request from %s", async (_name, site, headers, accepted) => {
    const outcome = await parseScanRequest(
      new Request(`${site}/api/analyze`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify({ url: "https://example.com/" }),
      }),
      "single",
    );

    expect(await refusal(outcome)).toEqual(
      accepted ? null : [403, "cross_origin_forbidden"],
    );
  });
});

/** The status and error code of a refused request; null when accepted. */
async function refusal(outcome: ScanRequestOutcome) {
  if (outcome.ok) return null;
  const body = (await outcome.response.json()) as { error: { code: string } };
  return [outcome.response.status, body.error.code];
}

describe("parseScanRequest body limits", () => {
  it("stops reading a chunked body once it exceeds 32 KiB", async () => {
    let cancelled = false;
    let chunksProduced = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksProduced += 1;
        controller.enqueue(new Uint8Array(16 * 1024));
        if (chunksProduced === 10) controller.close();
      },
      cancel() {
        cancelled = true;
      },
    });
    const init: RequestInit & { duplex: "half" } = {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      duplex: "half",
    };

    const outcome = await parseScanRequest(
      new Request("https://scrutinix.test/api/analyze", init),
      "single",
    );

    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.response.status).toBe(413);
    expect(cancelled).toBe(true);
    expect(chunksProduced).toBeLessThan(10);
  });
});
