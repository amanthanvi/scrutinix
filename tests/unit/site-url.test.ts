import { describe, expect, it, vi } from "vitest";

import { getSiteUrl } from "@/lib/site-url";

describe("getSiteUrl", () => {
  it("treats an empty value as unset, as .env.example says", () => {
    // The root layout builds a URL from this as it loads: "" would throw
    // on every page.
    for (const value of ["", "  ", undefined]) {
      vi.stubEnv("NEXT_PUBLIC_APP_URL", value);
      vi.stubEnv("NODE_ENV", "development");
      expect(getSiteUrl()).toBe("http://localhost:3000");
      vi.stubEnv("NODE_ENV", "production");
      expect(getSiteUrl()).toBe("https://www.scrutinix.net");
    }

    vi.stubEnv("NEXT_PUBLIC_APP_URL", " https://links.example ");
    expect(getSiteUrl()).toBe("https://links.example");
  });
});
