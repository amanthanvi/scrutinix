import { afterEach, describe, expect, it, vi } from "vitest";

import { ImageResponse } from "next/og";

import { CARD_SIZE, ResultCard } from "@/lib/og/cards";
import { loadOgFonts } from "@/lib/og/fonts";

afterEach(() => {
  vi.restoreAllMocks();
});

/** Drawn with the real renderer, which downloads a font from Google (or an
 * emoji from jsDelivr) for any character the card's own fonts lack. */
describe("a result card for a look-alike login name", () => {
  it.each(["paypal.com", "支付宝.com", "😀pay.com", "сбербанк.рф"])(
    "draws %s without asking anyone for a font",
    async (impersonates) => {
      const requested: string[] = [];
      const realFetch = globalThis.fetch;
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        // The renderer loads its own WebAssembly from a data: URL.
        if (url.startsWith("data:")) return realFetch(input, init);
        requested.push(url);
        throw new Error("The card must not use the network.");
      });
      const response = new ImageResponse(
        ResultCard({
          waterline:
            "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1 1'/>",
          verdict: "safe",
          tone: "suspicious",
          imperative: "Don't sign in or enter details here.",
          domain: "evil.com",
          impersonates,
          signature: undefined,
          capturedAt: "2026-10-06T09:00:00.000Z",
        }),
        { ...CARD_SIZE, fonts: await loadOgFonts() },
      );

      const image = await response.arrayBuffer().catch(() => null);
      expect(requested).toEqual([]);
      expect(image?.byteLength).toBeGreaterThan(1_000);
    },
  );
});
