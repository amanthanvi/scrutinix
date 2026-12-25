import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";

import { nextBin, refuseTakenPort, startNext } from "./next-server.mjs";

// E2E_PORT lets parallel worktrees run the suite side by side.
const PORT = process.env.E2E_PORT || "3000";

const require = createRequire(import.meta.url);
const playwrightCli = require.resolve("@playwright/test/cli");

// The e2e suite runs offline against deterministic fixtures by default
// (lib/server/test-fixtures.ts). Export SCRUTINIX_TEST_FIXTURES=0 to run
// the specs against the real providers instead.
const fixtures = (process.env.SCRUTINIX_TEST_FIXTURES ?? "1") === "1";
const childEnv = {
  ...process.env,
  E2E_PORT: PORT,
  SCRUTINIX_TEST_FIXTURES: fixtures ? "1" : "0",
  // The share-signing key, shared by the server and the specs
  // (tests/e2e/helpers.ts signs shared links with it). Fixture mode signs
  // only with this published, test-only key (lib/config/env.ts refuses any
  // other there, and refuses this one everywhere else), so a real key can
  // never sign fixture verdicts. Against real providers, a throwaway key
  // for this run. Never a real secret, and never reuse either.
  SHARE_SIGNING_SECRET: fixtures
    ? "e2e-only-share-signing-key-not-a-real-secret-0001"
    : randomBytes(32).toString("base64url"),
  SHARE_SIGNING_SECRET_PREVIOUS: "",
};

if (fixtures) {
  childEnv.UPSTASH_REDIS_REST_URL = "";
  childEnv.UPSTASH_REDIS_REST_TOKEN = "";
  childEnv.KV_REST_API_URL = "";
  childEnv.KV_REST_API_TOKEN = "";
}

await refuseTakenPort(PORT, "E2E_PORT");

// CI builds once in its own step and sets SKIP_BUILD=1.
if (process.env.SKIP_BUILD !== "1") {
  const build = spawnSync(process.execPath, [nextBin, "build"], {
    env: childEnv,
    stdio: "inherit",
  });
  if (build.status !== 0) {
    process.exit(build.status ?? 1);
  }
}

// Checks the port again: a build is long enough for another checkout to
// take it.
await startNext({
  name: "E2E",
  port: PORT,
  portVariable: "E2E_PORT",
  env: childEnv,
});

// Chromium unless the caller names engines: `--project=firefox`, or
// `npm run test:e2e:engines` for all three (playwright.config.ts).
const args = process.argv.slice(2);
const namesProject = args.some(
  (arg) => arg === "--project" || arg.startsWith("--project="),
);

const testRunner = spawn(
  process.execPath,
  [
    playwrightCli,
    "test",
    ...(namesProject ? args : ["--project=chromium", ...args]),
  ],
  {
    env: childEnv,
    stdio: "inherit",
  },
);

// Cancelled, or the server died: don't leave Playwright and its browsers.
process.once("exit", () => testRunner.kill("SIGTERM"));

const testExitCode = await new Promise((resolve) => {
  testRunner.once("exit", (code) => {
    resolve(code ?? 1);
  });
});

process.exit(testExitCode);
