import { describe, expect, it } from "vitest";

import { getRegistrableDomain } from "@/lib/domain/registrable-domain";

describe("getRegistrableDomain", () => {
  it("returns the last two labels for generic TLDs", () => {
    expect(getRegistrableDomain("www.example.com")).toBe("example.com");
    expect(getRegistrableDomain("a.b.c.example.net")).toBe("example.net");
    expect(getRegistrableDomain("example.org")).toBe("example.org");
  });

  it("keeps three labels for two-level public suffixes", () => {
    expect(getRegistrableDomain("www.example.co.uk")).toBe("example.co.uk");
    expect(getRegistrableDomain("shop.example.com.au")).toBe("example.com.au");
    expect(getRegistrableDomain("example.co.jp")).toBe("example.co.jp");
  });

  it("treats private suffix tenants as independent registrable domains", () => {
    expect(getRegistrableDomain("safe.github.io")).toBe("safe.github.io");
    expect(getRegistrableDomain("www.safe.github.io")).toBe("safe.github.io");
    expect(getRegistrableDomain("alpha.pages.dev")).toBe("alpha.pages.dev");
    expect(getRegistrableDomain("tenant.vercel.app")).toBe("tenant.vercel.app");
  });

  it.each([
    ["www.tenant.adaptable.app", "adaptable.app"],
    ["www.tenant.aivencloud.com", "www.tenant.aivencloud.com"],
    ["tenant.claudeusercontent.com", "tenant.claudeusercontent.com"],
    [
      "tenant.frame.claudeusercontent.com",
      "tenant.frame.claudeusercontent.com",
    ],
    ["app.tenant.cursorusercontent.com", "app.tenant.cursorusercontent.com"],
    ["tenant.codepen.app", "tenant.codepen.app"],
    ["tenant.codepen.dev", "tenant.codepen.dev"],
    ["tenant.here.now", "tenant.here.now"],
    ["tenant.online-server.cloud", "tenant.online-server.cloud"],
    ["tenant.scw.site", "tenant.scw.site"],
    ["tenant.ams.scw.site", "tenant.ams.scw.site"],
    ["tenant.waw.scw.site", "tenant.waw.scw.site"],
    ["tenant.vps.hrsn.au", "hrsn.au"],
    ["tenant.vps.hrsn.net", "tenant.vps.hrsn.net"],
  ])("locks the reviewed PSL boundary for %s", (hostname, expected) => {
    expect(getRegistrableDomain(hostname)).toBe(expected);
  });

  it("passes through IPs, single labels, and trailing dots", () => {
    expect(getRegistrableDomain("192.0.2.10")).toBe("192.0.2.10");
    expect(getRegistrableDomain("999.1.2.3")).toBe("999.1.2.3");
    expect(getRegistrableDomain("2001:db8::1")).toBe("2001:db8::1");
    expect(getRegistrableDomain("[2001:db8::1]")).toBe("[2001:db8::1]");
    expect(getRegistrableDomain("::ffff:192.0.2.10")).toBe("::ffff:192.0.2.10");
    expect(getRegistrableDomain("localhost")).toBe("localhost");
    expect(getRegistrableDomain("Example.COM.")).toBe("example.com");
  });
});
