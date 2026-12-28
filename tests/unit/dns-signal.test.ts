import {
  resolve4,
  resolve6,
  resolveCname,
  resolveMx,
  resolveNs,
  resolveTxt,
  reverse,
} from "node:dns/promises";
import { afterEach, describe, expect, it, vi } from "vitest";

import { lookupHostingNetwork } from "@/lib/server/providers/team-cymru";
import { runDnsSignal } from "@/lib/server/signals/dns";

vi.mock("@/lib/server/providers/team-cymru", () => ({
  lookupHostingNetwork: vi.fn(async () => undefined),
}));

vi.mock("node:dns/promises", () => ({
  reverse: vi.fn(),
  resolve4: vi.fn(),
  resolve6: vi.fn(),
  resolveCname: vi.fn(),
  resolveMx: vi.fn(),
  resolveNs: vi.fn(),
  resolveTxt: vi.fn(),
}));

const resolve4Mock = vi.mocked(resolve4);
const resolve6Mock = vi.mocked(resolve6);
const resolveCnameMock = vi.mocked(resolveCname);
const resolveMxMock = vi.mocked(resolveMx);
const resolveNsMock = vi.mocked(resolveNs);
const resolveTxtMock = vi.mocked(resolveTxt);
const reverseMock = vi.mocked(reverse);
const lookupHostingMock = vi.mocked(lookupHostingNetwork);

function mockEmptyLookups() {
  resolve4Mock.mockRejectedValue(
    Object.assign(new Error("ENODATA"), { code: "ENODATA" }),
  );
  resolve6Mock.mockRejectedValue(
    Object.assign(new Error("ENODATA"), { code: "ENODATA" }),
  );
  resolveCnameMock.mockRejectedValue(
    Object.assign(new Error("ENODATA"), { code: "ENODATA" }),
  );
  resolveMxMock.mockRejectedValue(
    Object.assign(new Error("ENODATA"), { code: "ENODATA" }),
  );
  resolveNsMock.mockRejectedValue(
    Object.assign(new Error("ENODATA"), { code: "ENODATA" }),
  );
  resolveTxtMock.mockRejectedValue(
    Object.assign(new Error("ENODATA"), { code: "ENODATA" }),
  );
}

describe("runDnsSignal", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("returns public A and AAAA addresses for a hostname", async () => {
    mockEmptyLookups();
    resolve4Mock.mockResolvedValue(["93.184.216.34"]);
    resolve6Mock.mockResolvedValue(["2606:2800:220:1:248:1893:25c8:1946"]);
    resolveMxMock.mockResolvedValue([
      { exchange: "mail.example.com", priority: 10 },
    ]);
    resolveNsMock.mockResolvedValue(["ns1.example.com"]);
    resolveTxtMock.mockResolvedValue([["v=spf1 -all"]]);

    const result = await runDnsSignal("https://example.com/path");

    expect(result.subjectType).toBe("hostname");
    expect(result.addresses).toEqual([
      "93.184.216.34",
      "2606:2800:220:1:248:1893:25c8:1946",
    ]);
    expect(result.mx).toEqual(["mail.example.com"]);
    expect(result.nameservers).toEqual(["ns1.example.com"]);
    expect(result.txt).toEqual(["v=spf1 -all"]);
    expect(result.anomalies).toEqual([]);
    expect(result.observations).toEqual([]);
  });

  it("observes when no A, AAAA, or CNAME records are returned", async () => {
    mockEmptyLookups();

    const result = await runDnsSignal("https://missing.example/");

    expect(result.addresses).toEqual([]);
    expect(result.cnames).toEqual([]);
    expect(result.observations).toContain(
      "No A, AAAA, or CNAME records were returned for the hostname.",
    );
  });

  it("tells a name that doesn't exist from a lookup that got no answer", async () => {
    const fail = (code: string) =>
      Object.assign(new Error(code), { code }) as never;

    mockEmptyLookups();
    resolve4Mock.mockRejectedValue(fail("ENOTFOUND"));
    resolve6Mock.mockRejectedValue(fail("ENOTFOUND"));
    expect(
      (await runDnsSignal("https://nxdomain.example/")).observations,
    ).toEqual(["The hostname doesn't exist in DNS."]);

    mockEmptyLookups();
    resolve4Mock.mockRejectedValue(fail("ESERVFAIL"));
    resolve6Mock.mockRejectedValue(fail("ETIMEOUT"));
    expect(
      (await runDnsSignal("https://servfail.example/")).observations,
    ).toEqual([
      "The DNS lookup failed or timed out, so we couldn't find the hostname's addresses.",
    ]);
  });

  it("says which lookups got no answer, and calls only a missing address lost coverage", async () => {
    const fail = (code: string) =>
      Object.assign(new Error(code), { code }) as never;

    mockEmptyLookups();
    resolve4Mock.mockResolvedValue(["93.184.216.34"]);
    // Every lookup answered, most of them "no such record": nothing missing.
    const complete = await runDnsSignal("https://example.test/");
    expect(complete).not.toHaveProperty("unanswered");
    expect(complete).not.toHaveProperty("warnings");

    // Evidence that feeds no score, and AAAA beside a working A: complete.
    for (const lookup of [
      resolve6Mock,
      resolveCnameMock,
      resolveMxMock,
      resolveNsMock,
      resolveTxtMock,
    ]) {
      lookup.mockRejectedValue(fail("ETIMEOUT"));
    }
    const located = await runDnsSignal("https://example.test/");
    expect(located.unanswered).toEqual(["AAAA", "CNAME", "MX", "NS", "TXT"]);
    expect(located).not.toHaveProperty("warnings");
    expect(located.observations).toEqual([]);

    // No address, and the lookup that would have given one got no answer.
    resolve4Mock.mockRejectedValue(fail("ENODATA"));
    expect(await runDnsSignal("https://example.test/")).toMatchObject({
      addresses: [],
      unanswered: ["AAAA", "CNAME", "MX", "NS", "TXT"],
      warnings: ["The DNS lookup for AAAA records got no answer."],
    });

    // A CNAME alone doesn't say where the name points.
    mockEmptyLookups();
    resolve4Mock.mockRejectedValue(fail("ESERVFAIL"));
    resolveCnameMock.mockResolvedValue(["edge.example-cdn.net"]);
    expect(await runDnsSignal("https://example.test/")).toMatchObject({
      cnames: ["edge.example-cdn.net"],
      unanswered: ["A"],
      warnings: ["The DNS lookup for A records got no answer."],
      observations: [
        "The DNS lookup failed or timed out, so we couldn't find the hostname's addresses.",
      ],
    });
  });

  it("tells an address with no reverse DNS from a lookup that got no answer", async () => {
    const reverseOf = async (code: string) => {
      reverseMock.mockRejectedValueOnce(
        Object.assign(new Error(code), { code }),
      );
      return runDnsSignal("http://93.184.216.34/");
    };
    const NONE = "No reverse DNS hostnames were returned for the IP address.";

    const none = await reverseOf("ENOTFOUND");
    expect(none.observations).toContain(NONE);
    expect(none).not.toHaveProperty("unanswered");

    const failed = await reverseOf("ESERVFAIL");
    expect(failed.observations).not.toContain(NONE);
    expect(failed.unanswered).toEqual(["PTR"]);
    expect(failed).not.toHaveProperty("warnings");
  });

  it("counts address records per family, so a dual-stack name isn't unusual", async () => {
    const ipv4 = (count: number) =>
      Array.from({ length: count }, (_, i) => `142.251.163.${90 + i}`);
    const ipv6 = (count: number) =>
      Array.from({ length: count }, (_, i) => `2607:f8b0:4004:c1f::${90 + i}`);
    const unusual =
      "The hostname resolves to an unusually high number of address records.";

    // youtu.be in production: 4 A and 4 AAAA records.
    mockEmptyLookups();
    resolve4Mock.mockResolvedValue(ipv4(4));
    resolve6Mock.mockResolvedValue(ipv6(4));
    expect((await runDnsSignal("https://youtu.be/")).anomalies).toEqual([]);

    mockEmptyLookups();
    resolve4Mock.mockResolvedValue(ipv4(5));
    resolve6Mock.mockResolvedValue(ipv6(5));
    expect((await runDnsSignal("https://dual.example/")).anomalies).toEqual([]);

    mockEmptyLookups();
    resolve4Mock.mockResolvedValue(ipv4(6));
    expect((await runDnsSignal("https://many4.example/")).anomalies).toEqual([
      unusual,
    ]);

    mockEmptyLookups();
    resolve6Mock.mockResolvedValue(ipv6(6));
    expect((await runDnsSignal("https://many6.example/")).anomalies).toEqual([
      unusual,
    ]);
  });

  it("flags punycode hostnames as anomalies", async () => {
    mockEmptyLookups();
    resolve4Mock.mockResolvedValue(["93.184.216.34"]);

    const result = await runDnsSignal("https://xn--e1aybc.example/");

    expect(result.anomalies).toContain("The hostname uses punycode encoding.");
    expect(result.addresses).toEqual(["93.184.216.34"]);
  });

  it("omits private resolved addresses without echoing them", async () => {
    mockEmptyLookups();
    resolve4Mock.mockResolvedValue(["192.168.1.20", "93.184.216.34"]);

    const result = await runDnsSignal("https://example.test/");
    const payload = JSON.stringify(result);

    expect(result.addresses).toEqual(["93.184.216.34"]);
    expect(result.observations).toContain(
      "Private or reserved addresses were omitted from the DNS result.",
    );
    expect(payload).not.toContain("192.168.1.20");
  });

  it("looks up the hosting network for the public addresses only", async () => {
    mockEmptyLookups();
    resolve4Mock.mockResolvedValue(["192.168.1.20", "93.184.216.34"]);
    const hosting = {
      ip: "93.184.216.34",
      asn: 64500,
      asName: "EXAMPLE-NET",
      prefix: "93.184.216.0/24",
      registeredCountry: "NL",
    };
    lookupHostingMock.mockResolvedValueOnce(hosting);
    const controller = new AbortController();

    const result = await runDnsSignal(
      "https://example.test/",
      controller.signal,
    );

    expect(lookupHostingMock).toHaveBeenCalledWith(
      ["93.184.216.34"],
      controller.signal,
    );
    expect(result.hosting).toEqual(hosting);
  });

  it("starts the preferred IPv4 hosting lookup while AAAA is still pending", async () => {
    vi.useFakeTimers();
    mockEmptyLookups();
    const ipv4 = "93.184.216.34";
    const ipv6 = "2606:2800:220:1:248:1893:25c8:1946";
    resolve4Mock.mockResolvedValue([ipv4]);
    resolve6Mock.mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve([ipv6]), 100)),
    );

    const pending = runDnsSignal("https://example.test/");
    await vi.advanceTimersByTimeAsync(0);
    expect(lookupHostingMock).toHaveBeenCalledWith([ipv4], undefined);
    await vi.advanceTimersByTimeAsync(100);
    expect((await pending).addresses).toEqual([ipv4, ipv6]);
    expect(lookupHostingMock).toHaveBeenCalledOnce();
  });

  it("uses IPv6 when all A records are private", async () => {
    mockEmptyLookups();
    const ipv6 = "2606:2800:220:1:248:1893:25c8:1946";
    resolve4Mock.mockResolvedValue(["192.168.1.20"]);
    resolve6Mock.mockResolvedValue([ipv6]);

    const result = await runDnsSignal("https://example.test/");
    expect(lookupHostingMock).toHaveBeenCalledExactlyOnceWith(
      [ipv6],
      undefined,
    );
    expect(result.addresses).toEqual([ipv6]);
  });

  it("leaves hosting unset when the lookup has no answer", async () => {
    mockEmptyLookups();
    resolve4Mock.mockResolvedValue(["93.184.216.34"]);
    lookupHostingMock.mockResolvedValueOnce(undefined);

    const result = await runDnsSignal("https://example.test/");

    expect(result).not.toHaveProperty("hosting");
    expect(result.addresses).toEqual(["93.184.216.34"]);
  });

  it("looks up the hosting network of a literal public IP", async () => {
    reverseMock.mockResolvedValueOnce([]);

    await runDnsSignal("http://93.184.216.34/");

    expect(lookupHostingMock).toHaveBeenCalledWith(
      ["93.184.216.34"],
      undefined,
    );
  });

  it("treats a bracketed IPv6 literal as the address, not a hostname", async () => {
    reverseMock.mockResolvedValueOnce([]);

    const result = await runDnsSignal("https://[2606:4700:4700::1111]/");

    expect(result.subjectType).toBe("ip");
    expect(resolve6Mock).not.toHaveBeenCalled();
    expect(lookupHostingMock).toHaveBeenCalledWith(
      ["2606:4700:4700::1111"],
      undefined,
    );
  });

  it("redacts literal private IP subjects", async () => {
    reverseMock.mockResolvedValueOnce([]);

    const result = await runDnsSignal("http://10.0.0.5/");
    const payload = JSON.stringify(result);

    expect(result.subjectType).toBe("ip");
    expect(result.addresses).toEqual([]);
    expect(result.observations).toContain(
      "Private or reserved addresses were omitted from the DNS result.",
    );
    expect(payload).not.toContain("10.0.0.5");
  });
});
