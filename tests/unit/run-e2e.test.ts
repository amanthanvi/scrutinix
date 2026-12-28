import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { expect, it } from "vitest";

it("refuses a port another checkout is serving instead of testing that server", async () => {
  const requests: string[] = [];
  const other = createServer((request, response) => {
    requests.push(`${request.method} ${request.url}`);
    response.end("another checkout");
  }).listen(0, "127.0.0.1");
  await once(other, "listening");
  const { port } = other.address() as AddressInfo;

  // `--list` keeps a run that gets past the check from opening a browser.
  const run = spawn(process.execPath, ["scripts/run-e2e.mjs", "--list"], {
    env: { ...process.env, E2E_PORT: String(port), SKIP_BUILD: "1" },
    stdio: ["ignore", "ignore", "pipe"],
  });
  try {
    let stderr = "";
    run.stderr.on("data", (chunk) => (stderr += String(chunk)));
    const [code] = (await once(run, "close")) as [number | null];

    expect(code).toBe(1);
    expect(stderr).toContain("set E2E_PORT to a free port");
    expect(requests).toEqual([]);
    expect(other.listening).toBe(true);
  } finally {
    run.kill();
    other.closeAllConnections();
    other.close();
  }
});
