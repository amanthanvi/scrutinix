import { describe, expect, it } from "vitest";

import { isBlockedNetworkAddress } from "@/lib/domain/blocked-address";
import {
  mayBeOneTimeLink,
  displayUrlOf,
  normalizeUrlInput,
  simplifyUrlForMatching,
} from "@/lib/domain/url";

describe("mayBeOneTimeLink", () => {
  it("recognizes common one-use routes and query keys locally", () => {
    for (const path of [
      "/reset-password/new",
      "/magic_link",
      "/?access_token=a",
      "/?otp=123",
      "/?%74oken=x",
    ]) {
      expect(mayBeOneTimeLink("example.org" + path)).toBe(true);
    }
    for (const address of [
      "example.org/login",
      "example.org/?q=token",
      "example.org/tokenization",
      "not a link",
    ]) {
      expect(mayBeOneTimeLink(address)).toBe(false);
    }
  });
});

describe("normalizeUrlInput", () => {
  it("keeps ambiguous messages out of the URL path", () => {
    for (const text of [
      "https://example.org/pay or https://other.org",
      "example.org/path and my private note",
      "not a link",
    ]) {
      expect(normalizeUrlInput(text).ok).toBe(false);
    }
    expect(normalizeUrlInput("  example.org/a%20b  ").ok).toBe(true);
  });

  it("normalizes hostnames by defaulting to https", () => {
    const result = normalizeUrlInput("example.com");

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.normalizedUrl).toBe("https://example.com/");
    }
  });

  it("rejects private and localhost destinations", () => {
    expect(normalizeUrlInput("http://127.0.0.1").ok).toBe(false);
    expect(normalizeUrlInput("http://192.168.1.3").ok).toBe(false);
    expect(normalizeUrlInput("http://localhost").ok).toBe(false);
  });

  it("judges an IPv4 address inside an IPv6 one by the IPv4 rules", () => {
    expect(isBlockedNetworkAddress("::ffff:127.0.0.1")).toBe(true);
    expect(isBlockedNetworkAddress("::10.0.0.1")).toBe(true);
    expect(isBlockedNetworkAddress("64:ff9b::a00:1")).toBe(true);
    expect(isBlockedNetworkAddress("64:ff9b::808:808")).toBe(false);
  });

  it.each([
    "http://app.localhost:3000/reset?token=abc",
    "app.localhost:3000",
    "localhost:3000/admin",
    "https://printer.local/",
    "https://home.arpa/reset?token=abc",
    "https://router.home.arpa/",
    "https://wiki.internal/page?key=abc",
  ])("keeps %s on this computer or network", (input) => {
    expect(normalizeUrlInput(input)).toEqual({
      ok: false,
      error: "Links to your own computer or private network can't be checked.",
    });
  });

  it.each([
    "https://notlocalhost.com/",
    "https://localhost.example.com/",
    "https://internal.example.com/",
    "https://thelocal.se/",
  ])("still checks %s, a public name that only sounds private", (input) => {
    expect(normalizeUrlInput(input).ok).toBe(true);
  });

  it.each([
    ["example.com:8080/login", "https://example.com:8080/login"],
    ["example.com:8080", "https://example.com:8080/"],
    ["Sub.Example.com:443?a=1", "https://sub.example.com/?a=1"],
    ["93.184.216.34:8080/login", "https://93.184.216.34:8080/login"],
  ])("reads %s as a site and its port", (input, normalizedUrl) => {
    expect(normalizeUrlInput(input)).toMatchObject({
      ok: true,
      value: { normalizedUrl },
    });
  });

  it.each([
    "mailto:someone@example.com",
    "javascript:alert(1)",
    "javascript:1/2",
    "tel:12345",
    "data:text/html,x",
    "example.com:8080@evil.example",
  ])("does not turn %s into a web link", (input) => {
    expect(normalizeUrlInput(input)).toEqual({
      ok: false,
      error: "Only web links (http or https) can be checked.",
    });
  });

  it("rejects reserved, CGNAT, TEST-NET, and multicast destinations", () => {
    expect(normalizeUrlInput("http://100.64.0.1").ok).toBe(false);
    expect(normalizeUrlInput("http://192.0.2.1").ok).toBe(false);
    expect(normalizeUrlInput("http://192.88.99.1").ok).toBe(false);
    expect(normalizeUrlInput("http://198.51.100.1").ok).toBe(false);
    expect(normalizeUrlInput("http://203.0.113.1").ok).toBe(false);
    expect(normalizeUrlInput("http://224.0.0.1").ok).toBe(false);
    expect(normalizeUrlInput("http://[2001:db8::1]").ok).toBe(false);
    expect(normalizeUrlInput("http://[fec0::1]").ok).toBe(false);
    expect(normalizeUrlInput("http://[3fff::1]").ok).toBe(false);
    expect(normalizeUrlInput("http://[5f00::1]").ok).toBe(false);
    expect(normalizeUrlInput("http://[100:0:0:1::1]").ok).toBe(false);
  });

  it("blocks each reserved range up to its edge and nothing past it", () => {
    const blocked = (address: string) => isBlockedNetworkAddress(address);
    // The first or last address inside a range, beside the one just outside.
    for (const [inside, outside] of [
      ["0.0.0.0", "1.0.0.0"],
      ["100.127.255.255", "100.128.0.0"],
      ["169.254.169.254", "169.253.255.255"],
      ["172.16.0.0", "172.15.255.255"],
      ["172.31.255.255", "172.32.0.0"],
      ["198.19.255.255", "198.20.0.0"],
      ["224.0.0.0", "223.255.255.255"],
      ["2001:1ff:ffff::1", "2001:200::1"],
      ["3fff:fff::1", "3fff:1000::1"],
      ["fe80::1", "fe7f::1"],
      ["fdff::1", "fbff::1"],
      ["64:ff9b:1::1", "64:ff9b:2::1"],
      ["::ffff:10.0.0.1", "::ffff:8.8.8.8"],
    ] as const) {
      expect([blocked(inside), blocked(outside)], inside).toEqual([
        true,
        false,
      ]);
    }
    expect(blocked("::")).toBe(true);
    expect(blocked("::1")).toBe(true);
  });

  it("treats IPv6 zone IDs as blocked link-local addresses", () => {
    expect(isBlockedNetworkAddress("fe80::1%eth0")).toBe(true);
    expect(isBlockedNetworkAddress("fe80::1%25eth0")).toBe(true);
  });

  it("measures the length limit on the normalized link it returns", () => {
    const tooLong = "That link is too long to check (over 2,048 characters).";
    // 420 characters as typed; percent-encoded, 2,420.
    const accented = normalizeUrlInput(
      `https://example.com/${"é".repeat(400)}`,
    );
    expect(accented.ok ? null : accented.error).toBe(tooLong);
    // A missing scheme counts too: "https://" pushes 2,041 typed past 2,048.
    const bare = normalizeUrlInput(`example.com/${"a".repeat(2_029)}`);
    expect(bare.ok ? null : bare.error).toBe(tooLong);
    // Exactly 2,048 once normalized is fine, and stays the same link.
    const fits = normalizeUrlInput(`https://example.com/${"é".repeat(338)}`);
    expect(fits.ok && fits.value.normalizedUrl.length).toBe(2_048);
    expect(
      fits.ok && normalizeUrlInput(fits.value.normalizedUrl),
    ).toMatchObject({
      ok: true,
      value: { normalizedUrl: fits.ok && fits.value.normalizedUrl },
    });
    // Over the limit as typed is still refused before parsing, even when
    // normalizing would drop the excess (a fragment).
    const fragment = normalizeUrlInput(
      `https://example.com/#${"a".repeat(2_048)}`,
    );
    expect(fragment.ok ? null : fragment.error).toBe(tooLong);
  });

  it("rejects unsupported protocols", () => {
    const result = normalizeUrlInput("ftp://example.com");

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/Only web links \(http or https\)/);
    }
  });

  it("lowercases the site but never the path", () => {
    // Each is its own page and its own cached result.
    expect(normalizeUrlInput("HTTPS://Example.com/AdminPanel")).toMatchObject({
      value: { normalizedUrl: "https://example.com/AdminPanel" },
    });
  });

  it("matches a feed's link with or without the closing slash", () => {
    expect(simplifyUrlForMatching("https://example.com/")).toBe(
      "https://example.com",
    );
  });
});

describe("displayUrlOf", () => {
  function display(input: string) {
    const result = normalizeUrlInput(input);
    if (!result.ok) throw new Error(result.error);
    return {
      shown: displayUrlOf(result.value),
      scanned: result.value.normalizedUrl,
    };
  }

  it("shows a typed fragment that the scan never sees", () => {
    expect(display("example.com/#/login")).toEqual({
      shown: "https://example.com/#/login",
      scanned: "https://example.com/",
    });
  });

  it("is the normalized link when nothing was typed after #", () => {
    expect(display("https://Example.com:443/a")).toEqual({
      shown: "https://example.com/a",
      scanned: "https://example.com/a",
    });
  });
});
