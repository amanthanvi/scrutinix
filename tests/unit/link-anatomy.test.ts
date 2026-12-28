import { parse } from "tldts";
import { describe, expect, it } from "vitest";

import {
  findImpersonatedDomain,
  registrableDomainOf,
  splitLinkAnatomy,
} from "@/lib/domain/link-anatomy";
import { getRegistrableDomain } from "@/lib/domain/registrable-domain";

const split = (url: string) => splitLinkAnatomy(parse, url);

describe("splitLinkAnatomy", () => {
  it("splits scheme, subdomain, registered domain, port, and path", () => {
    expect(split("https://www.example.co.uk:8443/a/b?c=1#d")).toEqual({
      href: "https://www.example.co.uk:8443/a/b?c=1#d",
      scheme: "https",
      userinfo: "",
      subdomain: "www",
      registeredDomain: "example.co.uk",
      port: ":8443",
      path: "/a/b?c=1#d",
      isIp: false,
      impersonates: null,
    });
  });

  it("names a domain spelled in the login name, which browsers ignore", () => {
    expect(split("https://www.paypal.com:pw@secure-login.xyz/")).toMatchObject({
      userinfo: "www.paypal.com",
      registeredDomain: "secure-login.xyz",
      impersonates: "paypal.com",
    });
    expect(split("https://user@example.com/")?.impersonates ?? null).toBeNull();
    expect(split("https://a:secret@example.com/")?.href).not.toContain(
      "secret",
    );
  });

  it.each([
    // An IP address is as good a place to send someone as a domain.
    ["https://www.paypal.com@93.184.216.34/", "paypal.com"],
    ["https://www.paypal.com@[2606:4700:4700::1111]/", "paypal.com"],
    // What follows the domain, or leads up to it, doesn't hide it.
    ["https://www.paypal.com%2Fsignin@evil.xyz/", "paypal.com"],
    ["https://www.paypal.com%5Csignin@evil.xyz/", "paypal.com"],
    ["https://www.paypal.com%E2%88%95signin@evil.xyz/", "paypal.com"],
    ["https://www.paypal.com%3A443@evil.xyz/", "paypal.com"],
    ["https://www.paypal.com%20@evil.xyz/", "paypal.com"],
    ["https://https%3A%2F%2Fwww.paypal.com%2F@evil.xyz/", "paypal.com"],
    ["https://%2F%2Fwww.paypal.com@evil.xyz/", "paypal.com"],
    ["https://secure_login.paypal.com@evil.xyz/", "paypal.com"],
    ["https://secure+login.www.paypal.com@evil.xyz/", "paypal.com"],
    ["https://login%20paypal.com@evil.xyz/", "paypal.com"],
    // Full-width letters and an ideographic full stop.
    ["https://www.ｐaypal。com@evil.xyz/", "paypal.com"],
  ])("reads the site in the login name of %s", (url, brand) => {
    expect(split(url)?.impersonates).toBe(brand);
  });

  it.each([
    "https://admin@93.184.216.34/",
    "https://me%40gmail.com@example.com/",
    "https://first.last%40gmail.com@example.com/",
    "https://93.184.216.34@example.com/",
    "https://www.example.com%2Fa@example.com/",
    "https://%2F@example.com/",
  ])("leaves an ordinary login name alone in %s", (url) => {
    expect(split(url)).toMatchObject({ impersonates: null });
  });

  it("drops a bare root path and keeps private-suffix tenants whole", () => {
    expect(split("https://safe.github.io/")).toMatchObject({
      subdomain: "",
      registeredDomain: "safe.github.io",
      path: "",
    });
  });

  it("treats IP literals as their own owner", () => {
    expect(split("http://192.168.0.1/login")).toMatchObject({
      isIp: true,
      registeredDomain: "192.168.0.1",
      subdomain: "",
      impersonates: null,
    });
    expect(split("http://[::1]:8080/")).toMatchObject({
      isIp: true,
      registeredDomain: "[::1]",
      port: ":8080",
    });
  });

  it("rejects anything that is not an http(s) URL", () => {
    expect(split("not a url")).toBeNull();
    expect(split("ftp://example.com/file")).toBeNull();
    expect(split("javascript:alert(1)")).toBeNull();
  });
});

describe("impersonation", () => {
  it.each([
    [
      "https://paypal.com.secure-login.xyz/verify",
      "secure-login.xyz",
      "paypal.com",
    ],
    // A run followed by more labels: every contiguous run is tested.
    [
      "https://www.paypal.com.signin.secure-login.xyz/",
      "secure-login.xyz",
      "paypal.com",
    ],
    // The e2e fixture host: the owner is on a non-ICANN suffix.
    [
      "https://paypal.com.malicious.scrutinix.test/",
      "scrutinix.test",
      "paypal.com",
    ],
    [
      "https://login.paypal.co.uk.account-check.top/",
      "account-check.top",
      "paypal.co.uk",
    ],
    ["https://apple.com.de.verify-id.net/", "verify-id.net", "apple.com"],
    // A country-code run counts when it names an impersonated brand.
    [
      "https://amazon.de.account-verify.net/",
      "account-verify.net",
      "amazon.de",
    ],
    [
      "https://secure.paypal.fr.login-check.top/",
      "login-check.top",
      "paypal.fr",
    ],
    // One- and two-letter names are sites too.
    ["https://x.com.account-verify.xyz/", "account-verify.xyz", "x.com"],
    ["https://www.hp.com.support-login.top/", "support-login.top", "hp.com"],
    ["https://ee.co.uk.bill-update.top/", "bill-update.top", "ee.co.uk"],
    ["https://x.com@evil.xyz/", "evil.xyz", "x.com"],
  ])("%s belongs to %s, not %s", (url, owner, brand) => {
    const anatomy = split(url);
    expect(anatomy?.registeredDomain).toBe(owner);
    expect(anatomy?.impersonates).toBe(brand);
  });

  it.each([
    "https://accounts.google.com/signin",
    "https://www.example.com/report.pdf",
    "https://report.pdf.example.com/",
    "https://mail.app.example.com/",
    "https://files.zip.example.com/",
    "https://en.us.example.com/",
    "https://www.us.example.com/",
    "https://www.com.example.com/",
    // Short names are ordinary host labels anywhere but .com and .co.uk.
    "https://qa.net.example.com/",
    "https://it.org.example.com/",
    "https://la.ca.us.example.com/",
    "https://s3.eu.example.com/",
    "https://www.paypal.com/",
    // The subdomain spells the owner itself: not a look-alike.
    "https://example.com.example.com/",
    "https://a.b.c.example.net/",
    "https://en.wikipedia.org/wiki/Example.com",
    // Regional and tenant hostnames put a country code in the subdomain.
    "https://acme.us.auth0.com/login",
    "https://api.us.example.com/",
    "https://shop.de.example.com/",
    "https://docs.ai.example.com/",
    "https://bank.ca.example.com/",
    "https://news.uk.example.com/",
    "https://portal.eu.example.org/",
  ])("does not flag %s", (url) => {
    expect(split(url)?.impersonates).toBeNull();
  });

  it("returns the first spelled domain when several appear", () => {
    expect(
      findImpersonatedDomain(parse, "paypal.com.apple.com.x", "evil.xyz"),
    ).toBe("paypal.com");
  });

  it("keeps the longest eligible domain at the first matching label", () => {
    const labels = "shop.com.au.example.org";
    expect(findImpersonatedDomain(parse, labels, "other.net")).toBe(
      "shop.com.au",
    );
    expect(findImpersonatedDomain(parse, labels, "shop.com.au")).toBe(
      "shop.com",
    );
    expect(split(`https://${labels}@other.net/`)?.impersonates).toBe(
      "shop.com.au",
    );
  });

  it("checks only hostname-sized runs and still finds a deep suffix late in a login", () => {
    let longest = 0;
    const measure: typeof parse = (value, options) => {
      longest = Math.max(longest, value.length);
      return parse(value, options);
    };
    const login = "section.".repeat(40) + "school.pvt.k12.ma.us";
    expect(
      splitLinkAnatomy(measure, `https://${login}@example.test/`)?.impersonates,
    ).toBe("school.pvt.k12.ma.us");
    expect(longest).toBeLessThanOrEqual(255);
  });
});

describe("registrableDomainOf", () => {
  it("shares one implementation with the server helper", () => {
    for (const host of [
      "www.example.co.uk",
      "tenant.vercel.app",
      "192.168.0.1",
      "localhost",
      "EXAMPLE.com.",
      "",
    ]) {
      expect(registrableDomainOf(parse, host)).toBe(getRegistrableDomain(host));
    }
    expect(registrableDomainOf(parse, "EXAMPLE.com.")).toBe("example.com");
  });
});
