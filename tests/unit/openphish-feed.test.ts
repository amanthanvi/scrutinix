import { afterEach, describe, expect, it, vi } from "vitest";

import { checkOpenPhishFeed } from "@/lib/server/providers/openphish-feed";

describe("checkOpenPhishFeed", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("gives up on a download that stalls after its headers, then tries again", async () => {
    vi.useFakeTimers();
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementationOnce(async (_input, init) => {
        const signal = init?.signal;
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode("https://a.example/"),
              );
              signal?.addEventListener("abort", () =>
                controller.error(signal.reason),
              );
            },
          }),
        );
      })
      .mockResolvedValue(new Response("https://listed.example/login\n"));

    // Every scan on the instance shares this one download.
    const scans = [
      checkOpenPhishFeed("https://one.example/"),
      checkOpenPhishFeed("https://two.example/"),
    ];
    const rejections = scans.map((scan) =>
      expect(scan).rejects.toThrow("Timed out after 8000ms."),
    );
    await vi.advanceTimersByTimeAsync(8_000);
    await Promise.all(rejections);
    expect(fetchMock).toHaveBeenCalledOnce();

    await expect(
      checkOpenPhishFeed("https://listed.example/login"),
    ).resolves.toMatchObject({ feed: "openphish", matchType: "url" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("matches a host that ends in a dot, whichever side has it", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("https://listed.example/login\nhttps://dotted.example./x\n"),
    );

    for (const url of [
      "https://listed.example./login",
      "https://dotted.example/x",
    ]) {
      expect(await checkOpenPhishFeed(url), url).toMatchObject({
        confidence: "high",
        matchType: "url",
      });
    }
    expect(
      await checkOpenPhishFeed("https://listed.example./other"),
    ).toMatchObject({ matchedUrl: "listed.example", matchType: "host" });
  });
});
