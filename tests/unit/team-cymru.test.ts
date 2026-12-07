import { createSocket, type Socket } from "node:dgram";

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";

import * as logger from "@/lib/server/logger";
import {
  createResolver,
  lookupHostingNetwork,
  originQueryName,
  parseAsNameRecords,
  parseOriginRecords,
  resetTeamCymruCacheForTests,
  selectHostingAddress,
  type TxtResolver,
} from "@/lib/server/providers/team-cymru";

function dnsError(code: string) {
  return Object.assign(new Error(code), { code });
}

/** Answers by query name; anything unlisted is NXDOMAIN. */
function fakeResolver(
  answers: Record<string, string[][] | Error>,
): TxtResolver & { queries: string[]; cancel: Mock<() => void> } {
  const queries: string[] = [];
  return {
    queries,
    cancel: vi.fn<() => void>(),
    async resolveTxt(name: string) {
      queries.push(name);
      const answer = answers[name] ?? dnsError("ENOTFOUND");
      if (answer instanceof Error) {
        throw answer;
      }
      return answer;
    },
  };
}

const V4_ORIGIN = "34.216.184.93.origin.asn.cymru.com";

describe("selectHostingAddress", () => {
  it("prefers the first public IPv4 address", () => {
    expect(
      selectHostingAddress([
        "2606:2800:220:1:248:1893:25c8:1946",
        "93.184.216.34",
        "93.184.216.35",
      ]),
    ).toBe("93.184.216.34");
  });

  it("falls back to IPv6 and skips private, reserved, and documentation addresses", () => {
    expect(
      selectHostingAddress([
        "10.0.0.5",
        "192.168.1.1",
        "203.0.113.10",
        "fd00::1",
        "2001:db8::1",
        "2606:4700::6810:84e5",
      ]),
    ).toBe("2606:4700::6810:84e5");
  });

  it("queries IPv6 only inside global unicast 2000::/3", () => {
    for (const address of [
      "4000::1",
      "::ffff:8.8.8.8",
      "::ffff:808:808",
      "::8.8.8.8",
      "64:ff9b::808:808",
      "5f00::1",
      "100::1",
      "fe80::1",
      "fe80::1%eth0",
      "ff02::1",
      "2001::1",
      "2001:2::1",
      "2002:808:808::1",
      "3fff::1",
    ]) {
      expect(selectHostingAddress([address]), address).toBeNull();
    }
    expect(selectHostingAddress(["::ffff:8.8.8.8", "4000::1"])).toBeNull();
    expect(selectHostingAddress(["2a00:1450:4001:80b::200e"])).toBe(
      "2a00:1450:4001:80b::200e",
    );
    expect(selectHostingAddress(["2620:4f:8000::42"])).toBe("2620:4f:8000::42");
  });

  it("returns null when nothing is queryable", () => {
    expect(selectHostingAddress(["127.0.0.1", "::1", "not-an-ip"])).toBeNull();
    expect(selectHostingAddress([])).toBeNull();
  });
});

describe("originQueryName", () => {
  it("reverses IPv4 octets under origin.asn.cymru.com", () => {
    expect(originQueryName("93.184.216.34")).toBe(V4_ORIGIN);
  });

  it("reverses all 32 IPv6 nibbles under origin6.asn.cymru.com", () => {
    expect(originQueryName("2606:4700::6810:84e5")).toBe(
      "5.e.4.8.0.1.8.6.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.7.4.6.0.6.2.origin6.asn.cymru.com",
    );
  });

  it("rejects non-addresses", () => {
    expect(originQueryName("example.com")).toBeNull();
  });
});

describe("Cymru TXT parsing", () => {
  it("reads an IPv4 origin answer", () => {
    expect(
      parseOriginRecords([["13335 | 1.1.1.0/24 | AU | apnic | 2011-08-11"]]),
    ).toEqual({ asn: 13335, prefix: "1.1.1.0/24" });
  });

  it("reads an IPv6 origin answer split across TXT strings", () => {
    expect(
      parseOriginRecords([
        ["13335 | 2606:4700::/32 | US | ar", "in | 2010-07-14"],
      ]),
    ).toEqual({ asn: 13335, prefix: "2606:4700::/32" });
  });

  it("takes the most specific prefix and the first of several origin ASNs", () => {
    expect(
      parseOriginRecords([
        ["3356 | 8.0.0.0/9 | US | arin | 1992-12-01"],
        ["15169 36040 | 8.8.8.0/24 | US | arin | 2023-12-28"],
      ]),
    ).toEqual({ asn: 15169, prefix: "8.8.8.0/24" });
  });

  it("returns null for malformed answers", () => {
    expect(parseOriginRecords([])).toBeNull();
    expect(parseOriginRecords([["not a cymru answer"]])).toBeNull();
    expect(parseOriginRecords([["AS13335 | 1.1.1.0/24 | AU"]])).toBeNull();
    expect(parseOriginRecords([["0 | 1.1.1.0/24 | AU"]])).toBeNull();
  });

  it("keeps the ASN but drops a malformed prefix", () => {
    expect(parseOriginRecords([["64500 | 1.1.1.0/99 | Netherlands"]])).toEqual({
      asn: 64500,
      prefix: null,
    });
  });

  it("keeps no country from the AS record when it is unknown", () => {
    expect(
      parseAsNameRecords([["64500 | ZZ | ripencc | | EXAMPLE-NET"]], 64500),
    ).toEqual({ asName: "EXAMPLE-NET", country: null });
  });

  it("reads the AS name without its repeated country suffix", () => {
    expect(
      parseAsNameRecords(
        [["13335 | US | arin | 2010-07-14 | CLOUDFLARENET, US"]],
        13335,
      ),
    ).toEqual({ asName: "CLOUDFLARENET", country: "US" });
    expect(
      parseAsNameRecords(
        [["24940 | DE | ripencc | 2002-06-03 | HETZNER-AS, DE"]],
        24940,
      ),
    ).toEqual({ asName: "HETZNER-AS", country: "DE" });
  });

  it("ignores AS answers for a different ASN and strips control characters", () => {
    expect(
      parseAsNameRecords([["15169 | US | arin | 2000-03-30 | GOOGLE, US"]], 1),
    ).toBeNull();
    expect(
      parseAsNameRecords(
        [["64500 | NL | ripencc | | EVIL\u202eNET\u0007"]],
        64500,
      ),
    ).toEqual({ asName: "EVILNET", country: "NL" });
  });
});

describe("lookupHostingNetwork", () => {
  beforeEach(() => {
    resetTeamCymruCacheForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("returns the network for an IPv4 address", async () => {
    const resolver = fakeResolver({
      [V4_ORIGIN]: [["15133 | 93.184.216.0/24 | EU | ripencc | 2008-06-02"]],
      "AS15133.asn.cymru.com": [
        ["15133 | US | arin | 2007-03-19 | EDGECAST, US"],
      ],
    });

    await expect(
      lookupHostingNetwork(["93.184.216.34"], undefined, resolver),
    ).resolves.toEqual({
      ip: "93.184.216.34",
      asn: 15133,
      asName: "EDGECAST",
      prefix: "93.184.216.0/24",
      registeredCountry: "US",
    });
  });

  it("returns the network for an IPv6-only host", async () => {
    const ip = "2606:4700::6810:84e5";
    const resolver = fakeResolver({
      [originQueryName(ip)!]: [
        ["13335 | 2606:4700::/32 | US | arin | 2010-07-14"],
      ],
      "AS13335.asn.cymru.com": [
        ["13335 | US | arin | 2010-07-14 | CLOUDFLARENET, US"],
      ],
    });

    const hosting = await lookupHostingNetwork([ip], undefined, resolver);
    expect(hosting).toMatchObject({ ip, asn: 13335, asName: "CLOUDFLARENET" });
  });

  it("records NXDOMAIN as no routed origin, without an error", async () => {
    const warn = vi.spyOn(logger, "logWarn").mockImplementation(() => {});
    const resolver = fakeResolver({});

    await expect(
      lookupHostingNetwork(["93.184.216.34"], undefined, resolver),
    ).resolves.toEqual({
      ip: "93.184.216.34",
      asn: null,
      asName: null,
      prefix: null,
      registeredCountry: null,
    });
    expect(resolver.queries).toEqual([V4_ORIGIN]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("leaves hosting unset on a timeout and logs no address", async () => {
    const warn = vi.spyOn(logger, "logWarn").mockImplementation(() => {});
    const resolver = fakeResolver({ [V4_ORIGIN]: dnsError("ETIMEOUT") });

    await expect(
      lookupHostingNetwork(["93.184.216.34"], undefined, resolver),
    ).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith("dns.hosting_lookup_failed", {
      stage: "origin",
      code: "ETIMEOUT",
    });
    expect(JSON.stringify(warn.mock.calls)).not.toContain("93.184");
  });

  it("gives up on a query after 2 s however many nameservers stay silent", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(logger, "logWarn").mockImplementation(() => {});
    const resolver = fakeResolver({});
    // Like c-ares with several silent nameservers: no answer within 2 s,
    // and a cancel rejects the pending query.
    resolver.resolveTxt = (name: string) => {
      resolver.queries.push(name);
      return new Promise((_, reject) => {
        resolver.cancel.mockImplementation(() =>
          reject(dnsError("ECANCELLED")),
        );
      });
    };

    let settled = false;
    const lookup = lookupHostingNetwork(
      ["93.184.216.34"],
      undefined,
      resolver,
    ).finally(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(1_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    expect(settled).toBe(true);
    await expect(lookup).resolves.toBeUndefined();
    expect(resolver.cancel).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledExactlyOnceWith("dns.hosting_lookup_failed", {
      stage: "origin",
      code: "ETIMEOUT",
    });
  });

  it("leaves hosting unset on a malformed origin answer", async () => {
    vi.spyOn(logger, "logWarn").mockImplementation(() => {});
    const resolver = fakeResolver({ [V4_ORIGIN]: [["garbage"]] });

    await expect(
      lookupHostingNetwork(["93.184.216.34"], undefined, resolver),
    ).resolves.toBeUndefined();
  });

  it("keeps the ASN but no country when the AS lookup fails", async () => {
    vi.spyOn(logger, "logWarn").mockImplementation(() => {});
    // AS15133's prefix is registered in EU, the network itself in US: the
    // prefix country must never stand in for the network's.
    const resolver = fakeResolver({
      [V4_ORIGIN]: [["15133 | 93.184.216.0/24 | EU | ripencc | 2008-06-02"]],
      "AS15133.asn.cymru.com": dnsError("ETIMEOUT"),
    });

    await expect(
      lookupHostingNetwork(["93.184.216.34"], undefined, resolver),
    ).resolves.toEqual({
      ip: "93.184.216.34",
      asn: 15133,
      asName: null,
      prefix: "93.184.216.0/24",
      registeredCountry: null,
    });
  });

  it("caches AS names per ASN", async () => {
    const answers = {
      [V4_ORIGIN]: [["64500 | 93.184.216.0/24 | NL | ripencc | 2008-06-02"]],
      "35.216.184.93.origin.asn.cymru.com": [
        ["64500 | 93.184.216.0/24 | NL | ripencc | 2008-06-02"],
      ],
      "AS64500.asn.cymru.com": [
        ["64500 | NL | ripencc | 2008-06-02 | EXAMPLE-NET, NL"],
      ],
    };
    const first = fakeResolver(answers);
    const second = fakeResolver(answers);

    await lookupHostingNetwork(["93.184.216.34"], undefined, first);
    const hosting = await lookupHostingNetwork(
      ["93.184.216.35"],
      undefined,
      second,
    );

    expect(first.queries).toHaveLength(2);
    expect(second.queries).toEqual(["35.216.184.93.origin.asn.cymru.com"]);
    expect(hosting?.asName).toBe("EXAMPLE-NET");
  });

  it("never queries a private, reserved, or IPv4-mapped address", async () => {
    const resolver = fakeResolver({});

    await expect(
      lookupHostingNetwork(
        ["10.0.0.5", "192.168.0.1", "4000::1", "::ffff:8.8.8.8"],
        undefined,
        resolver,
      ),
    ).resolves.toBeUndefined();
    expect(resolver.queries).toEqual([]);
  });

  it("cancels in-flight queries when the scan aborts", async () => {
    const warn = vi.spyOn(logger, "logWarn").mockImplementation(() => {});
    const controller = new AbortController();
    const resolver = fakeResolver({});
    resolver.resolveTxt = (name: string) => {
      resolver.queries.push(name);
      return new Promise((_, reject) => {
        resolver.cancel.mockImplementation(() =>
          reject(dnsError("ECANCELLED")),
        );
        controller.abort();
      });
    };

    await expect(
      lookupHostingNetwork(["93.184.216.34"], controller.signal, resolver),
    ).resolves.toBeUndefined();
    expect(resolver.cancel).toHaveBeenCalledOnce();
    expect(warn).not.toHaveBeenCalled();
  });

  it("never starts the AS query when the scan aborts as the origin answers", async () => {
    const warn = vi.spyOn(logger, "logWarn").mockImplementation(() => {});
    const controller = new AbortController();
    const resolver = fakeResolver({
      "AS15133.asn.cymru.com": [
        ["15133 | US | arin | 2007-03-19 | EDGECAST, US"],
      ],
    });
    resolver.resolveTxt = async (name: string) => {
      resolver.queries.push(name);
      // The answer is already in hand when the abort lands, so the
      // cancel listener has nothing left to cancel.
      controller.abort();
      return [["15133 | 93.184.216.0/24 | EU | ripencc | 2008-06-02"]];
    };

    await expect(
      lookupHostingNetwork(["93.184.216.34"], controller.signal, resolver),
    ).resolves.toBeUndefined();
    expect(resolver.queries).toEqual([V4_ORIGIN]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("does nothing once the scan has already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const resolver = fakeResolver({});

    await expect(
      lookupHostingNetwork(["93.184.216.34"], controller.signal, resolver),
    ).resolves.toBeUndefined();
    expect(resolver.queries).toEqual([]);
  });
});

/**
 * A nameserver on 127.0.0.1 that stays silent (`null`) or answers each
 * TXT query after `delayMs` with the Cymru record for its name.
 */
async function loopbackNameserver(delayMs: number | null) {
  const socket: Socket = createSocket("udp4");
  const queries: string[] = [];
  socket.on("message", (query, from) => {
    let end = 12;
    const labels: string[] = [];
    while (query[end]) {
      labels.push(query.toString("latin1", end + 1, end + 1 + query[end]!));
      end += query[end]! + 1;
    }
    const name = labels.join(".");
    queries.push(name);
    if (delayMs === null) {
      return;
    }
    const text = Buffer.from(
      name === V4_ORIGIN
        ? "15133 | 93.184.216.0/24 | EU | ripencc | 2008-06-02"
        : "15133 | US | arin | 2007-03-19 | EDGECAST, US",
    );
    const header = Buffer.from(query.subarray(0, 12));
    header.writeUInt16BE(0x8180, 2); // response, recursion, NOERROR
    header.writeUInt32BE(0x00010001, 4); // one question, one answer
    header.writeUInt32BE(0, 8);
    const record = Buffer.alloc(12);
    record.writeUInt16BE(0xc00c, 0); // the question's name
    record.writeUInt16BE(16, 2); // TXT
    record.writeUInt16BE(1, 4); // IN
    record.writeUInt32BE(60, 6);
    record.writeUInt16BE(text.length + 1, 10);
    const answer = Buffer.concat([
      header,
      query.subarray(12, end + 5),
      record,
      Buffer.from([text.length]),
      text,
    ]);
    setTimeout(() => socket.send(answer, from.port, from.address), delayMs);
  });
  await new Promise<void>((resolve) => socket.bind(0, "127.0.0.1", resolve));
  return {
    server: `127.0.0.1:${socket.address().port}`,
    queries,
    close: () => socket.close(),
  };
}

describe("lookupHostingNetwork over several nameservers", () => {
  const open: Array<{ close(): void }> = [];

  beforeEach(() => {
    resetTeamCymruCacheForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    for (const nameserver of open.splice(0)) {
      nameserver.close();
    }
  });

  async function nameservers(...delays: Array<number | null>) {
    const started = await Promise.all(delays.map(loopbackNameserver));
    open.push(...started);
    return started;
  }

  it("asks the next nameserver inside the 2 s when the first stays silent", async () => {
    const warn = vi.spyOn(logger, "logWarn").mockImplementation(() => {});
    const [silent, working] = await nameservers(null, 10);
    const started = performance.now();

    const hosting = await lookupHostingNetwork(
      ["93.184.216.34"],
      undefined,
      createResolver([silent!.server, working!.server]),
    );

    expect(hosting).toEqual({
      ip: "93.184.216.34",
      asn: 15133,
      asName: "EDGECAST",
      prefix: "93.184.216.0/24",
      registeredCountry: "US",
    });
    // Each query is answered inside its own cap, not after it.
    expect(performance.now() - started).toBeLessThan(2 * 2_000);
    expect(silent!.queries).toContain(V4_ORIGIN);
    expect(warn).not.toHaveBeenCalled();
  }, 10_000);

  it("keeps the first nameserver's answer when it lands after the second was asked", async () => {
    const warn = vi.spyOn(logger, "logWarn").mockImplementation(() => {});
    // The AS name is already known, so only the origin query reaches the
    // stubs and the wait is the first server's alone.
    globalThis.__cymruAsNames = new Map([
      [15133, { asName: "EDGECAST", country: "US", cachedAt: Date.now() }],
    ]);
    // The second server starts at 400 ms; the first answers at 650 ms.
    const [slow, silent] = await nameservers(650, null);
    const started = performance.now();

    const hosting = await lookupHostingNetwork(
      ["93.184.216.34"],
      undefined,
      createResolver([slow!.server, silent!.server]),
    );

    expect(hosting).toEqual({
      ip: "93.184.216.34",
      asn: 15133,
      asName: "EDGECAST",
      prefix: "93.184.216.0/24",
      registeredCountry: "US",
    });
    expect(performance.now() - started).toBeLessThan(2_000);
    // The second query did start before the answer, so this is the late
    // answer of a query that was still allowed to finish.
    await vi.waitFor(() => expect(silent!.queries).toEqual([V4_ORIGIN]));
    expect(warn).not.toHaveBeenCalled();
  }, 10_000);

  it("still gives up at 2 s, once, when every nameserver stays silent", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const warn = vi.spyOn(logger, "logWarn").mockImplementation(() => {});
    const silent = await nameservers(null, null, null, null);

    let settled = false;
    const lookup = lookupHostingNetwork(
      ["93.184.216.34"],
      undefined,
      createResolver(silent.map(({ server }) => server)),
    ).finally(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(1_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    await expect(lookup).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledExactlyOnceWith("dns.hosting_lookup_failed", {
      stage: "origin",
      code: "ETIMEOUT",
    });
    // Every nameserver got its turn before the cap, and nothing is left
    // to ask once it has passed.
    expect(vi.getTimerCount()).toBe(0);
    await vi.waitFor(
      () => {
        for (const nameserver of silent) {
          expect(nameserver.queries).toEqual([V4_ORIGIN]);
        }
      },
      { timeout: 5_000 },
    );
  }, 10_000);
});
