import { beforeEach, describe, expect, it, vi } from "vitest";

const resolve4Mock = vi.hoisted(() =>
  vi.fn<(name: string) => Promise<string[]>>(),
);

vi.mock("node:dns/promises", () => ({
  Resolver: class {
    resolve4 = resolve4Mock;
  },
}));

import { resetEnvForTests } from "@/lib/config/env";
import { queryDnsbls } from "@/lib/server/providers/dnsbl";

const HEALTHY_SELF_TESTS = {
  "dbltest.com.dbl.spamhaus.org": ["127.0.1.2"],
  "test.surbl.org.multi.surbl.org": ["127.0.0.126"],
};

/**
 * Healthy self-tests plus per-name answers: addresses, or an error code. The
 * error names the query, as a real one does, so a leaked DQS key would show.
 */
function routeLookups(answers: Record<string, string[] | string> = {}) {
  const known: Record<string, string[] | string> = {
    ...HEALTHY_SELF_TESTS,
    ...answers,
  };
  resolve4Mock.mockImplementation(async (name) => {
    const answer = known[name] ?? "ENOTFOUND";
    if (typeof answer === "string") {
      throw Object.assign(new Error(`queryA ${answer} ${name}`), {
        code: answer,
      });
    }
    return answer;
  });
}

beforeEach(() => {
  resolve4Mock.mockReset();
});

describe("queryDnsbls", () => {
  it("maps Spamhaus DBL phishing listings to high-confidence matches", async () => {
    routeLookups({ "phish.example.dbl.spamhaus.org": ["127.0.1.4"] });

    const outcome = await queryDnsbls("phish.example");

    expect(outcome.matches).toContainEqual({
      feed: "spamhaus-dbl",
      matchedUrl: "phish.example",
      detail: "lists this domain as a phishing domain",
      confidence: "high",
      matchType: "host",
    });
    expect(outcome.warnings).toEqual([]);
  });

  it("reads an answer with several Spamhaus codes as its strongest listing", async () => {
    routeLookups({
      "phish.example.dbl.spamhaus.org": ["127.0.1.2", "127.0.1.4"],
    });

    const outcome = await queryDnsbls("phish.example");

    expect(outcome.matches).toContainEqual(
      expect.objectContaining({
        feed: "spamhaus-dbl",
        detail: "lists this domain as a phishing domain",
        confidence: "high",
      }),
    );
  });

  it("decodes the SURBL bitmask", async () => {
    routeLookups({ "phish.example.multi.surbl.org": ["127.0.0.8"] });

    const outcome = await queryDnsbls("phish.example");

    expect(outcome.matches).toContainEqual(
      expect.objectContaining({
        feed: "surbl",
        detail: "lists this domain for phishing",
        confidence: "high",
      }),
    );
  });

  it("words a SURBL listing of a hacked site as that, not as cracked software", async () => {
    routeLookups({ "hacked.example.multi.surbl.org": ["127.0.0.128"] });

    const outcome = await queryDnsbls("hacked.example");

    expect(outcome.matches).toEqual([
      expect.objectContaining({
        feed: "surbl",
        detail: "lists this domain as a site that was broken into",
        confidence: "high",
      }),
    ]);
  });

  it("reads SURBL's access-blocked answer as unavailable, never clean", async () => {
    // Blocked before the self-test: every SURBL name answers 127.0.0.1.
    routeLookups({
      "test.surbl.org.multi.surbl.org": ["127.0.0.1"],
      "any.example.multi.surbl.org": ["127.0.0.1"],
    });
    expect(await queryDnsbls("any.example")).toMatchObject({
      matches: [],
      warnings: [
        "SURBL lookups are unavailable from this runtime's DNS resolver.",
      ],
    });

    // Blocked after a healthy self-test.
    globalThis.__dnsblZoneHealth = undefined;
    routeLookups({ "any.example.multi.surbl.org": ["127.0.0.1"] });
    expect(await queryDnsbls("any.example")).toMatchObject({
      matches: [],
      warnings: [
        "SURBL lookup failed: the list rejects queries from this runtime's DNS resolver.",
      ],
    });
  });

  it("never reads a listing code it can't name as clean", async () => {
    routeLookups({ "any.example.multi.surbl.org": ["127.0.0.2"] });

    expect(await queryDnsbls("any.example")).toMatchObject({
      matches: [],
      warnings: ["SURBL lookup failed: it gave an answer we don't recognize."],
    });
  });

  it("says whether any list answered", async () => {
    routeLookups({ "any.example.multi.surbl.org": "ESERVFAIL" });
    // Spamhaus answered; SURBL didn't.
    expect((await queryDnsbls("any.example")).answered).toBe(true);

    routeLookups({
      "any.example.dbl.spamhaus.org": "ESERVFAIL",
      "any.example.multi.surbl.org": "ESERVFAIL",
    });
    expect((await queryDnsbls("any.example")).answered).toBe(false);
  });

  it("treats NXDOMAIN as clean", async () => {
    routeLookups();

    const outcome = await queryDnsbls("clean.example");

    expect(outcome.matches).toEqual([]);
    expect(outcome.warnings).toEqual([]);
  });

  it("treats Spamhaus resolver-error sentinels as unavailable, never clean", async () => {
    routeLookups({
      "any.example.dbl.spamhaus.org": ["127.255.255.254"],
    });

    const outcome = await queryDnsbls("any.example");

    expect(outcome.matches).toEqual([]);
    expect(outcome.warnings).toContainEqual(
      expect.stringContaining("Spamhaus DBL lookup failed"),
    );
  });

  it("ignores answers outside 127/8 (wildcarding resolvers)", async () => {
    routeLookups({
      "any.example.dbl.spamhaus.org": ["198.51.100.99"],
    });

    const outcome = await queryDnsbls("any.example");

    expect(outcome.matches).toEqual([]);
    expect(outcome.warnings).toContainEqual(
      expect.stringContaining("wildcarding"),
    );
  });

  it("disables a zone whose self-test fails and says so once", async () => {
    routeLookups({ "dbltest.com.dbl.spamhaus.org": "ETIMEOUT" });

    const outcome = await queryDnsbls("whatever.example");

    expect(outcome.warnings).toContainEqual(
      expect.stringContaining(
        "Spamhaus DBL lookups are unavailable from this runtime's DNS resolver",
      ),
    );
    expect(outcome.matches).toEqual([]);

    // A second query reuses the cached health verdict without re-testing.
    const callsAfterFirst = resolve4Mock.mock.calls.length;
    await queryDnsbls("another.example");
    const spamhausCalls = resolve4Mock.mock.calls
      .slice(callsAfterFirst)
      .filter(([name]) => String(name).endsWith("dbl.spamhaus.org"));
    expect(spamhausCalls).toHaveLength(0);
  });

  describe("with a Spamhaus DQS key", () => {
    const KEY = "abcdefghijklmnopqrstuvwxyz";
    const DQS = `${KEY}.dbl.dq.spamhaus.net`;

    function useKey(key = KEY) {
      vi.stubEnv("SPAMHAUS_DQS_KEY", key);
      resetEnvForTests();
    }

    it("queries the DQS zone instead of the public mirror", async () => {
      useKey();
      routeLookups({
        [`dbltest.com.${DQS}`]: ["127.0.1.2"],
        [`phish.example.${DQS}`]: ["127.0.1.4"],
      });

      const outcome = await queryDnsbls("phish.example");

      expect(outcome.warnings).toEqual([]);
      expect(outcome.matches).toContainEqual(
        expect.objectContaining({ feed: "spamhaus-dbl", confidence: "high" }),
      );
      const names = resolve4Mock.mock.calls.map(([name]) => String(name));
      expect(names.some((name) => name.endsWith("dbl.spamhaus.org"))).toBe(
        false,
      );
    });

    it("reports a disabled key as unavailable without echoing the key", async () => {
      useKey();
      routeLookups({ [`dbltest.com.${DQS}`]: ["127.255.255.250"] });

      const outcome = await queryDnsbls("any.example");

      expect(outcome.matches).toEqual([]);
      expect(outcome.warnings).toContain(
        "Spamhaus DBL lookups are unavailable: the list did not accept this deployment's access key.",
      );
      expect(JSON.stringify(outcome)).not.toContain(KEY);
    });

    it.each([
      ["127.255.255.251", "did not accept this deployment's access key"],
      [
        "127.255.255.254",
        "Spamhaus DBL lookup failed: the list rejects queries from this runtime's DNS resolver.",
      ],
    ])("never reads the error answer %s as a listing", async (code, reason) => {
      useKey();
      routeLookups({
        [`dbltest.com.${DQS}`]: ["127.0.1.2"],
        [`any.example.${DQS}`]: [code],
      });

      const outcome = await queryDnsbls("any.example");

      expect(outcome.matches).toEqual([]);
      expect(outcome.warnings).toContainEqual(expect.stringContaining(reason));
    });

    it("never leaks the key from a DNS error message", async () => {
      useKey();
      routeLookups({
        [`dbltest.com.${DQS}`]: ["127.0.1.2"],
        [`any.example.${DQS}`]: "ETIMEOUT",
      });

      const outcome = await queryDnsbls("any.example");

      expect(outcome.warnings).toContain(
        "Spamhaus DBL lookup failed: no answer (ETIMEOUT).",
      );
      expect(JSON.stringify(outcome)).not.toContain(KEY);
    });

    it("trims the key and accepts up to the 63-character label limit", async () => {
      const longKey = "a".repeat(63);
      useKey(`  ${longKey}\n`);
      routeLookups();

      await queryDnsbls("any.example");

      const names = resolve4Mock.mock.calls.map(([name]) => String(name));
      expect(names).toContain(`dbltest.com.${longKey}.dbl.dq.spamhaus.net`);

      resolve4Mock.mockClear();
      useKey("a".repeat(64));
      await queryDnsbls("any.example");
      const fallback = resolve4Mock.mock.calls.map(([name]) => String(name));
      expect(fallback).toContain("dbltest.com.dbl.spamhaus.org");
    });

    it("ignores a key that is not a single alphanumeric label", async () => {
      useKey("abc.evil.example");
      routeLookups();

      await queryDnsbls("any.example");

      const names = resolve4Mock.mock.calls.map(([name]) => String(name));
      expect(names).toContain("dbltest.com.dbl.spamhaus.org");
      expect(names.some((name) => name.includes("evil"))).toBe(false);
    });
  });

  it("retries a transiently failed self-test after a minute, not six hours", async () => {
    vi.useFakeTimers();
    try {
      routeLookups({ "dbltest.com.dbl.spamhaus.org": "ETIMEOUT" });

      const first = await queryDnsbls("any.example");
      expect(first.warnings).toHaveLength(1);

      routeLookups();
      vi.advanceTimersByTime(61_000);
      const second = await queryDnsbls("any.example");
      expect(second.warnings).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("skips IP literals outright", async () => {
    for (const address of ["192.0.2.1", "[2606:4700:4700::1111]"]) {
      expect(await queryDnsbls(address), address).toEqual({
        matches: [],
        warnings: [],
        answered: false,
      });
    }
    expect(resolve4Mock).not.toHaveBeenCalled();
  });
});
