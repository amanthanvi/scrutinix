import { describe, expect, it } from "vitest";

import { getScanRequestCost } from "@/lib/server/scan-cost";

describe("getScanRequestCost", () => {
  it("charges one token for a single scan", async () => {
    const request = new Request("https://scrutinix.test/api/analyze", {
      method: "POST",
      body: JSON.stringify({ url: "https://example.com" }),
    });

    await expect(getScanRequestCost(request, "/api/analyze")).resolves.toBe(1);
  });

  it("bounds chunked batch reads and charges rejected oversized bodies once", async () => {
    let chunksProduced = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksProduced += 1;
        controller.enqueue(new Uint8Array(16 * 1024));
        if (chunksProduced === 10) controller.close();
      },
    });
    const init: RequestInit & { duplex: "half" } = {
      method: "POST",
      body,
      duplex: "half",
      headers: { "content-type": "application/json" },
    };

    const cost = await getScanRequestCost(
      new Request("https://scrutinix.test/api/analyze/batch", init),
      "/api/analyze/batch",
    );

    expect(cost).toBe(1);
    expect(chunksProduced).toBeLessThan(10);
  });
});
