import { afterEach, describe, expect, it, vi } from "vitest";

import { getSignalDetailEntries } from "@/components/shared/signal-utils";
import { normalizeUrlInput } from "@/lib/domain/url";
import { getFixtureSignalProviders } from "@/lib/server/test-fixtures";

describe("clean fixture", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("never shows an expired certificate or registration beside a Safe verdict", async () => {
    // Fixed dates would have expired on 1 January 2027.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2031-06-01T00:00:00.000Z"));
    vi.stubEnv("SCRUTINIX_TEST_FIXTURES", "1");
    const target = normalizeUrlInput("https://example.com/");
    if (!target.ok) throw new Error("The fixture link must be valid.");
    const providers = getFixtureSignalProviders(target.value)!;

    const ssl = await providers.ssl();
    expect(getSignalDetailEntries("ssl", ssl)).toContainEqual({
      label: "Expires in",
      value: `${ssl.daysRemaining} days`,
    });
    const { expiresAt } = await providers.whois();
    expect(Date.parse(expiresAt!)).toBeGreaterThan(Date.now());
  });
});
