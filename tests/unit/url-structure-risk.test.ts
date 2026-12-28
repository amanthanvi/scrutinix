import { describe, expect, it } from "vitest";

import { getUrlStructureRisk } from "@/lib/domain/url-structure-risk";

describe("getUrlStructureRisk", () => {
  it("detects script extensions and non-standard https port on literal IP", () => {
    const risk = getUrlStructureRisk("https://15.58.86.110:38376/bin.sh");
    expect(risk.scoreDelta).toBeGreaterThan(0);
    expect(risk.reasons.join(" ")).toMatch(
      /script or shell|non-standard HTTPS port/i,
    );
  });

  it("scores an IPv6 literal on an odd port as it does an IPv4 one", () => {
    const ipv4 = getUrlStructureRisk("https://15.58.86.110:38376/");
    const ipv6 = getUrlStructureRisk("https://[2606:4700::1111]:38376/");
    expect(ipv4.scoreDelta).toBeCloseTo(0.26);
    expect(ipv6).toEqual(ipv4);
  });

  it("reads a host that ends in a dot as the same host", () => {
    // With the dot, the TLD of a brand's own ending read as a subdomain.
    for (const url of ["https://about.google/", "https://paypa1.com/"]) {
      expect(getUrlStructureRisk(url.replace(/\/$/, "./"))).toEqual(
        getUrlStructureRisk(url),
      );
    }
    expect(getUrlStructureRisk("https://about.google./").reasons).toEqual([]);
  });

  it("returns empty delta for a normal https URL", () => {
    const risk = getUrlStructureRisk("https://example.com/about");
    expect(risk.scoreDelta).toBe(0);
    expect(risk.reasons).toHaveLength(0);
  });

  it("does not treat ccTLDs in the hostname as script extensions", () => {
    for (const host of [
      "https://news.pl/",
      "https://example.py/",
      "https://nic.sh/",
    ]) {
      const risk = getUrlStructureRisk(host);
      expect(risk.reasons.join(" ")).not.toMatch(/script or shell/i);
      expect(risk.reasons.some((r) => r.includes(".pl"))).toBe(false);
    }
  });

  it("still flags script-like extensions in the path", () => {
    const risk = getUrlStructureRisk("https://example.com/install.ps1");
    expect(risk.reasons.join(" ")).toMatch(/script or shell/i);
    expect(risk.scoreDelta).toBeGreaterThan(0);
  });

  it("flags domains one typo away from an impersonated brand", () => {
    for (const url of [
      "https://paypa1.com/login",
      "https://payapl.com/",
      "https://microsofl.com/",
    ]) {
      const risk = getUrlStructureRisk(url);
      expect(risk.reasons.join(" ")).toMatch(/one typo away/i);
      expect(risk.scoreDelta).toBeGreaterThanOrEqual(0.22);
    }
  });

  it("flags brand names attached with affixes or buried in subdomains", () => {
    const affix = getUrlStructureRisk("https://paypal-secure-login.example/");
    expect(affix.reasons.join(" ")).toMatch(/extra words to "paypal"/i);

    const subdomain = getUrlStructureRisk("https://paypal.com.evil.example/");
    expect(subdomain.reasons.join(" ")).toMatch(/subdomain of an unrelated/i);
  });

  it("never flags known official brand domains", () => {
    for (const url of [
      "https://www.paypal.com/",
      "https://paypal.co.uk/signin",
      "https://accounts.google.com/",
      "https://github.com/user/repo",
      "https://metamask.io/",
      "https://telegram.org/",
    ]) {
      const risk = getUrlStructureRisk(url);
      expect(risk.scoreDelta).toBe(0);
      expect(risk.reasons).toHaveLength(0);
    }
  });

  it("flags exact brand labels on unrelated registrable domains", () => {
    for (const url of [
      "https://google.support/account",
      "https://paypal.github.io/login",
      "https://paypal.pages.dev/login",
      "https://paypal.claudeusercontent.com/login",
      "https://paypal.tenant.cursorusercontent.com/login",
      "https://paypal.tenant.aivencloud.com/login",
    ]) {
      const risk = getUrlStructureRisk(url);
      expect(risk.reasons.join(" ")).toMatch(/unrelated domain/i);
      expect(risk.scoreDelta).toBeGreaterThanOrEqual(0.22);
    }
  });

  it("does not false-positive on compound names without separators", () => {
    const risk = getUrlStructureRisk("https://amazonaws.com/bucket");
    expect(risk.reasons.join(" ")).not.toMatch(/typo|impersonation/i);
  });

  it("flags punycode hostnames mixing Latin with lookalike scripts", () => {
    // xn--pypal-4ve.com decodes to pаypal.com with a Cyrillic "а".
    const risk = getUrlStructureRisk("https://xn--pypal-4ve.com/");
    expect(risk.reasons.join(" ")).toMatch(/homograph/i);
    expect(risk.scoreDelta).toBeGreaterThanOrEqual(0.2);
  });

  it("leaves legitimate single-script internationalized domains alone", () => {
    // xn--80akhbyknj4f (испытание) is fully Cyrillic but not Latin-lookalike.
    const risk = getUrlStructureRisk("https://xn--80akhbyknj4f.com/");
    expect(risk.reasons.join(" ")).not.toMatch(/homograph/i);
  });
});
