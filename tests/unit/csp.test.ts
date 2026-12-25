import { expect, it, vi } from "vitest";

it("builds a production policy with a nonce and no outside host", async () => {
  vi.stubEnv("NODE_ENV", "production");
  vi.resetModules();
  const { buildContentSecurityPolicy, createCspNonce } =
    await import("@/lib/server/csp");
  const nonce = createCspNonce();
  const csp = buildContentSecurityPolicy(nonce);

  expect(csp.split("; ")).toEqual(
    expect.arrayContaining([
      `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`,
      "connect-src 'self'",
      "style-src 'self' 'unsafe-inline'",
    ]),
  );
  // Threat providers are called by the server only.
  expect(csp).not.toMatch(/https?:|wss?:/);
});
