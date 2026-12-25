import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const applyRateLimit = vi.hoisted(() => vi.fn());

vi.mock("@/lib/server/rate-limit", () => ({
  applyRateLimit,
  getClientRateLimitId: () => "203.0.113.10",
}));

import { proxy } from "@/proxy";

function batchRequest(
  body: string,
  headers: Record<string, string>,
): NextRequest {
  return new NextRequest("https://scrutinix.test/api/analyze/batch", {
    method: "POST",
    body,
    headers,
  });
}

describe("proxy batch rate-limit charging", () => {
  beforeEach(() => {
    applyRateLimit.mockReset();
    applyRateLimit.mockResolvedValue({ success: true, remaining: 49 });
  });

  it.each<[string, Record<string, string>, number, number]>([
    ["a non-JSON body once", { "content-type": "text/plain" }, 10, 1],
    [
      "a hostile origin once",
      {
        "content-type": "application/json",
        origin: "https://attacker.example",
      },
      10,
      1,
    ],
    [
      "a same-origin batch by its URLs",
      { "content-type": "application/json", origin: "https://scrutinix.test" },
      3,
      3,
    ],
  ])("charges %s", async (_name, headers, count, cost) => {
    const body = JSON.stringify({
      urls: Array(count).fill("https://example.com"),
    });

    await proxy(batchRequest(body, headers));

    expect(applyRateLimit).toHaveBeenCalledWith("203.0.113.10", cost, "scan");
  });

  it("preserves the original request body after charging", async () => {
    const body = JSON.stringify({
      urls: ["https://example.com", "https://example.org"],
    });
    const request = batchRequest(body, {
      "content-type": "application/json",
    });

    await proxy(request);

    await expect(request.text()).resolves.toBe(body);
  });

  it("meters the per-result share image on the image tier", async () => {
    await proxy(new NextRequest("https://scrutinix.test/og/result?shared=abc"));

    expect(applyRateLimit).toHaveBeenCalledWith("203.0.113.10", 1, "image");
  });

  it("answers 429 with the wait the message was worded from in Retry-After", async () => {
    applyRateLimit.mockResolvedValue({
      success: false,
      remaining: 0,
      retryAfterSeconds: 18_000,
      error: { code: "rate_limited" },
    });

    const response = await proxy(
      new NextRequest("https://scrutinix.test/og/result?shared=abc"),
    );

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("18000");
  });
});
