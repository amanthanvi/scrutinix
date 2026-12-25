import { lookup } from "node:dns/promises";

import { describe, expect, it, vi } from "vitest";

import { assertPublicNetworkTarget } from "@/lib/server/public-network-target";

vi.mock("node:dns/promises", () => ({
  lookup: vi.fn(),
}));

const lookupMock = vi.mocked(lookup);

describe("public network target guard", () => {
  it("allows public literal IP targets", async () => {
    const result = await assertPublicNetworkTarget("93.184.216.34");

    expect(result.ok).toBe(true);
    expect(lookupMock).not.toHaveBeenCalled();
  });

  it("blocks private literal IP targets", async () => {
    const result = await assertPublicNetworkTarget("10.0.0.5");

    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.error).toContain("private");
    expect(lookupMock).not.toHaveBeenCalled();
  });

  it("blocks private DNS resolution answers", async () => {
    mockLookupAll([
      {
        address: "192.168.1.20",
        family: 4,
      },
    ]);

    const result = await assertPublicNetworkTarget("example.test");

    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.error).toContain("192.168.1.20");
  });

  it("bounds DNS resolution by the active probe time budget", async () => {
    vi.useFakeTimers();
    lookupMock.mockImplementationOnce(() => new Promise(() => {}) as never);

    try {
      const pending = assertPublicNetworkTarget("example.test", {
        timeoutMs: 1_000,
      });
      await vi.advanceTimersByTimeAsync(1_500);

      await expect(pending).resolves.toEqual({
        ok: false,
        error: expect.stringContaining("time budget"),
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("allows public DNS resolution answers", async () => {
    mockLookupAll([
      {
        address: "93.184.216.34",
        family: 4,
      },
      {
        address: "2606:2800:220:1:248:1893:25c8:1946",
        family: 6,
      },
    ]);

    const result = await assertPublicNetworkTarget("example.test");

    expect(result.ok).toBe(true);
    expect(result.ok ? result.resolution.addresses : []).toEqual([
      "93.184.216.34",
      "2606:2800:220:1:248:1893:25c8:1946",
    ]);
  });
});

function mockLookupAll(records: Array<{ address: string; family: 4 | 6 }>) {
  lookupMock.mockResolvedValueOnce(records as never);
}
