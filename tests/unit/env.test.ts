import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { getEnv, resetEnvForTests } from "@/lib/config/env";

describe("env parsing", () => {
  it("applies defaults for optional values", () => {
    delete process.env.OPENPHISH_FEED_URL;

    const env = getEnv();

    expect(env.OPENPHISH_FEED_URL).toBe("https://openphish.com/feed.txt");
  });

  it("treats empty strings as unset instead of throwing", () => {
    // A copied .env.example ships KEY= placeholders; those must degrade the
    // provider, not brick every scan with a ZodError.
    vi.stubEnv("VIRUSTOTAL_API_KEY", "");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "");
    vi.stubEnv("OPENPHISH_FEED_URL", "   ");

    const env = getEnv();

    expect(env.VIRUSTOTAL_API_KEY).toBeUndefined();
    expect(env.NEXT_PUBLIC_APP_URL).toBeUndefined();
    expect(env.OPENPHISH_FEED_URL).toBe("https://openphish.com/feed.txt");
  });

  it("still rejects malformed non-empty values", () => {
    vi.stubEnv("OPENPHISH_FEED_URL", "not-a-url");

    expect(() => getEnv()).toThrow();

    // The shared store is optional: its users fall back to memory, so a
    // mistyped address never stops a scan.
    vi.stubEnv("OPENPHISH_FEED_URL", "");
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "my-db.upstash.io");
    resetEnvForTests();

    expect(() => getEnv()).not.toThrow();
  });

  it("never signs with the published e2e key outside fixture mode", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const published = "e2e-only-share-signing-key-not-a-real-secret-0001";
    vi.stubEnv("SHARE_SIGNING_SECRET", published);
    vi.stubEnv("SCRUTINIX_TEST_FIXTURES", "");
    expect(getEnv().SHARE_SIGNING_SECRET).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain("published e2e test key");
    expect(String(warn.mock.calls[0]?.[0])).not.toContain(published);
    warn.mockRestore();
  });

  it("signs only with the published e2e key in fixture mode", () => {
    // Fixtures score any unknown host Safe: a real key there would sign a
    // "Safe" for whatever link anyone asks about.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const published = "e2e-only-share-signing-key-not-a-real-secret-0001";
    const real = "a-real-production-share-key-0123456789abcdef";
    const previous = "a-real-previous-share-key-0123456789abcdef";
    vi.stubEnv("SCRUTINIX_TEST_FIXTURES", "1");
    vi.stubEnv("SHARE_SIGNING_SECRET", real);
    vi.stubEnv("SHARE_SIGNING_SECRET_PREVIOUS", previous);
    expect(getEnv().SHARE_SIGNING_SECRET).toBeUndefined();
    expect(getEnv().SHARE_SIGNING_SECRET_PREVIOUS).toBeUndefined();
    // One warning for both keys, naming them but never their values.
    expect(warn).toHaveBeenCalledTimes(1);
    const logged = String(warn.mock.calls[0]?.[0]);
    expect(logged).toContain("SHARE_SIGNING_SECRET");
    expect(logged).toContain("SHARE_SIGNING_SECRET_PREVIOUS");
    expect(logged).toContain("test fixtures are on");
    expect(logged).not.toContain(real);
    expect(logged).not.toContain(previous);

    warn.mockClear();
    vi.stubEnv("SHARE_SIGNING_SECRET", published);
    vi.stubEnv("SHARE_SIGNING_SECRET_PREVIOUS", "");
    resetEnvForTests();
    expect(getEnv().SHARE_SIGNING_SECRET).toBe(published);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("keeps a share-signing secret only when it is at least 32 characters", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("SHARE_SIGNING_SECRET", ` ${"s".repeat(32)} `);
    vi.stubEnv("SHARE_SIGNING_SECRET_PREVIOUS", "");
    expect(getEnv().SHARE_SIGNING_SECRET).toBe("s".repeat(32));
    expect(getEnv().SHARE_SIGNING_SECRET_PREVIOUS).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();

    vi.stubEnv("SHARE_SIGNING_SECRET", "p".repeat(31));
    vi.stubEnv("SHARE_SIGNING_SECRET_PREVIOUS", "p".repeat(31));
    resetEnvForTests();
    expect(getEnv().SHARE_SIGNING_SECRET).toBeUndefined();
    expect(getEnv().SHARE_SIGNING_SECRET_PREVIOUS).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).not.toContain("p".repeat(31));
    warn.mockRestore();
  });

  it("leaves share signing unset, without a warning, for a copied .env.example", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const example = readFileSync(
      resolve(process.cwd(), ".env.example"),
      "utf8",
    );
    const entries = new Map(
      example
        .split("\n")
        .map((line) => /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line))
        .flatMap((match) => (match ? [[match[1]!, match[2]!] as const] : [])),
    );

    expect(entries.get("SHARE_SIGNING_SECRET")).toBe("");
    expect(entries.get("SHARE_SIGNING_SECRET_PREVIOUS")).toBe("");
    for (const [key, value] of entries) vi.stubEnv(key, value);

    const env = getEnv();
    expect(env.SHARE_SIGNING_SECRET).toBeUndefined();
    expect(env.SHARE_SIGNING_SECRET_PREVIOUS).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
