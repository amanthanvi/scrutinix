import { describe, expect, it } from "vitest";

import {
  extractSharedLink,
  linkFromMessage,
  resolvePrefill,
} from "@/lib/domain/share-launch";

describe("linkFromMessage", () => {
  it("keeps a fragment and drops the surrounding message", () => {
    expect(
      linkFromMessage("My parcel is here (https://example.org/#/post)."),
    ).toBe("https://example.org/#/post");
    expect(
      linkFromMessage(
        "See this document\nhttps://example.org/paper\nThank you",
      ),
    ).toBe("https://example.org/paper");
  });

  it("ends a link at Chinese and Japanese punctuation", () => {
    expect(linkFromMessage("これを見て「https://a.example/x」")).toBe(
      "https://a.example/x",
    );
    expect(linkFromMessage("https://a.example，请看")).toBe(
      "https://a.example",
    );
  });

  it("doesn't silently choose between sites or change a literal address", () => {
    for (const text of [
      "https://one.example/path!",
      "one.example\nhttps://two.example",
      "Go to one.example or https://two.example",
      "https://two.example/ or go to www.one.example/path",
      "See https://one.example and https://two.example",
      "See http://localhost",
      "no link here",
    ]) {
      expect(linkFromMessage(text)).toBeNull();
    }
  });
});

describe("extractSharedLink", () => {
  it("takes the link Android puts inside the shared text", () => {
    expect(
      extractSharedLink({
        url: "",
        text: "Your parcel is waiting: https://parcel-help.example/track?id=42 reply STOP to opt out",
        title: "Delivery",
      }),
    ).toBe("https://parcel-help.example/track?id=42");
  });

  it("prefers the url field, then text, then title", () => {
    expect(
      extractSharedLink({
        url: "https://first.example/",
        text: "https://second.example/",
      }),
    ).toBe("https://first.example/");
    expect(
      extractSharedLink({ text: "no link here", title: "https://t.example/a" }),
    ).toBe("https://t.example/a");
  });

  it("drops sentence punctuation and unpaired closers, keeps paired ones", () => {
    expect(extractSharedLink({ text: "See https://a.example/x." })).toBe(
      "https://a.example/x",
    );
    expect(extractSharedLink({ text: "(https://a.example/x)" })).toBe(
      "https://a.example/x",
    );
    expect(
      extractSharedLink({
        text: "https://en.wikipedia.org/wiki/Mercury_(planet), right?",
      }),
    ).toBe("https://en.wikipedia.org/wiki/Mercury_(planet)");
    expect(extractSharedLink({ text: '"https://a.example/q?x=1"!' })).toBe(
      "https://a.example/q?x=1",
    );
  });

  it.each([
    ["これを見て「https://a.example/x」", "https://a.example/x"],
    ["見て「https://a.example」", "https://a.example/"],
    ["詳細は https://a.example/x。次の案内", "https://a.example/x"],
    ["（https://a.example/x）を参照", "https://a.example/x"],
    ["请看https://a.example/x，谢谢", "https://a.example/x"],
    ["https://a.example，请看", "https://a.example/"],
    ["【重要】https://a.example/x？", "https://a.example/x"],
    // Browsers read "。" between the names of a site as a dot.
    ["点击 https://bit。ly/abc 领取", "https://bit.ly/abc"],
    ["https://www。evil.com。cn/x", "https://www.evil.com.cn/x"],
    ["见 https://例子。公司.cn/x 谢谢", "https://xn--fsqu00a.xn--55qx5d.cn/x"],
    ["请看 https://a.example。谢谢你", "https://a.example/"],
    // One link and nothing else is taken as written, marks and all.
    [
      "https://a.example/けいおん！",
      "https://a.example/%E3%81%91%E3%81%84%E3%81%8A%E3%82%93%EF%BC%81",
    ],
  ])("finds the link in %s", (text, link) => {
    expect(extractSharedLink({ text })).toBe(link);
  });

  it("trims a long run of closers in one pass, not one rescan per closer", () => {
    // Rescanning the link for each closer took ~0.9 s of CPU for 15,000
    // ")" in a body under the share cap. Measured in CPU time, because a
    // busy machine doubled the wall time of the right answer.
    for (const tail of [")".repeat(20_000), ").".repeat(10_000)]) {
      const before = process.cpuUsage();
      expect(
        extractSharedLink({ text: `See https://example.com/x${tail}` }),
      ).toBe("https://example.com/x");
      const { user, system } = process.cpuUsage(before);
      expect((user + system) / 1_000).toBeLessThan(150);
    }
    // Pairs still count across the run: one "(" keeps one ")".
    expect(
      extractSharedLink({
        text: `See https://example.com/a_(b${")".repeat(5)}, then (x]`,
      }),
    ).toBe("https://example.com/a_(b)");
    expect(extractSharedLink({ text: "[https://example.com/a[1]]." })).toBe(
      "https://example.com/a[1]",
    );
  });

  it("takes the url field whole: its punctuation is part of the link", () => {
    expect(extractSharedLink({ url: "https://example.com/a'b" })).toBe(
      "https://example.com/a'b",
    );
    expect(extractSharedLink({ url: "https://example.com/important!" })).toBe(
      "https://example.com/important!",
    );
    expect(extractSharedLink({ url: "  https://example.com/q?x=1.)  " })).toBe(
      "https://example.com/q?x=1.)",
    );
    // Not a link: look in the text instead.
    expect(
      extractSharedLink({ url: "Delivery", text: "https://t.example/a" }),
    ).toBe("https://t.example/a");
  });

  it("takes text that is one link and nothing else as written", () => {
    expect(extractSharedLink({ text: "https://example.com/important!" })).toBe(
      "https://example.com/important!",
    );
    expect(
      extractSharedLink({ text: "\nhttps://example.com/it's-here.\n" }),
    ).toBe("https://example.com/it's-here.");
    expect(extractSharedLink({ title: "https://example.com/a)" })).toBe(
      "https://example.com/a)",
    );
  });

  it("keeps apostrophes inside a link in a sentence, and trims the sentence's own", () => {
    expect(
      extractSharedLink({ text: "Mark's link: https://example.com/a'b, ok?" }),
    ).toBe("https://example.com/a'b");
    expect(extractSharedLink({ text: "Open 'https://example.com/x'." })).toBe(
      "https://example.com/x",
    );
    expect(
      extractSharedLink({
        text: "Look at this https://example.com/important!",
      }),
    ).toBe("https://example.com/important");
    expect(
      extractSharedLink({
        text: "(see https://en.wikipedia.org/wiki/Mercury_(planet))",
      }),
    ).toBe("https://en.wikipedia.org/wiki/Mercury_(planet)");
  });

  it("normalizes centrally: scheme case, default port, fragment", () => {
    expect(
      extractSharedLink({ text: "HTTPS://Login.Example:443/path#frag" }),
    ).toBe("https://login.example/path");
  });

  it("returns null without an http(s) link, or when the first can't be checked", () => {
    expect(extractSharedLink({})).toBeNull();
    expect(extractSharedLink({ text: "just words" })).toBeNull();
    expect(extractSharedLink({ text: "ftp://files.example/x" })).toBeNull();
    expect(extractSharedLink({ text: "bare.example/no-scheme" })).toBeNull();
    expect(
      extractSharedLink({
        text: "http://localhost:8080/admin then https://public.example/",
      }),
    ).toBeNull();
    expect(extractSharedLink({ url: "http://192.168.1.1/" })).toBeNull();
  });
});

describe("resolvePrefill", () => {
  it("prefills a checkable link, normalized", () => {
    expect(resolvePrefill("example.com/a")).toBe("https://example.com/a");
    expect(resolvePrefill("HTTPS://Example.com:443/a#x")).toBe(
      "https://example.com/a",
    );
  });

  it("prefills nothing for a missing, invalid, or unscannable value", () => {
    expect(resolvePrefill(null)).toBeNull();
    expect(resolvePrefill("")).toBeNull();
    expect(resolvePrefill("javascript:alert(1)")).toBeNull();
    expect(resolvePrefill("http://127.0.0.1/")).toBeNull();
    expect(resolvePrefill("not a link at all")).toBeNull();
  });
});
