import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The scripts run against stand-ins for Next, Playwright, and Lighthouse
// that write their own pid, so each test can see what is left running.
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "scrutinix-scripts-"));
});
afterEach(() => {
  for (const name of ["server", "runner"]) {
    if (alive(name)) process.kill(pidOf(name), "SIGKILL");
  }
  rmSync(dir, { recursive: true, force: true });
});

const RECORD_PID = (name: string) =>
  `require("node:fs").writeFileSync(${JSON.stringify(join(dir, `${name}.pid`))}, String(process.pid));`;
const SERVER = `
  const port = process.argv[process.argv.indexOf("--port") + 1];
  require("node:http").createServer((request, response) => {
    if (request.url.startsWith("/die")) process.exit(request.url === "/die" ? 1 : 0);
    response.end();
  }).listen(Number(port), "127.0.0.1");
`;

function write(path: string, content: string) {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), content);
}

function pidOf(name: string) {
  return Number(readFileSync(join(dir, `${name}.pid`), "utf8"));
}

function alive(name: string) {
  if (!existsSync(join(dir, `${name}.pid`))) return false;
  try {
    process.kill(pidOf(name), 0);
    return true;
  } catch {
    return false;
  }
}

async function listen() {
  const server = createServer((socket) => socket.end());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { server, port: String((server.address() as AddressInfo).port) };
}

async function freePort() {
  const { server, port } = await listen();
  server.close();
  await once(server, "close");
  return port;
}

async function run(script: string, env: Record<string, string> = {}) {
  const child = spawn(process.execPath, [script], {
    cwd: dir,
    env: { ...process.env, ...env },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr += chunk));
  const ended = once(child.stderr, "end");
  const [code] = await once(child, "exit");
  // The last lines can arrive after the exit. Not "close", and not for long:
  // a process left behind would hold stderr open.
  await Promise.race([ended, sleep(2_000)]);
  return { code, stderr };
}

function copyScript(name: string) {
  for (const file of [name, "next-server.mjs"]) {
    cpSync(resolve("scripts", file), join(dir, "scripts", file));
  }
  return join(dir, "scripts", name);
}

describe("scripts that start a server", { timeout: 20_000 }, () => {
  it("check-bundle-budget fails when its server is killed by a signal", async () => {
    write(
      "node_modules/next/dist/bin/next",
      `process.kill(process.pid, "SIGKILL");`,
    );
    const { code, stderr } = await run(
      resolve("scripts/check-bundle-budget.mjs"),
    );
    expect(code).toBe(1);
    expect(stderr).toContain("Budget server exited before it was ready.");
  });

  function fakeNext() {
    write("node_modules/next/dist/bin/next.js", RECORD_PID("server") + SERVER);
  }

  function fakeE2e(die = "/die") {
    fakeNext();
    write(
      "node_modules/@playwright/test/cli.js",
      `${RECORD_PID("runner")}
      setInterval(() => {}, 1_000);
      fetch(\`http://127.0.0.1:\${process.env.E2E_PORT}${die}\`).catch(() => {});`,
    );
    return copyScript("run-e2e.mjs");
  }

  it("run-e2e stops Playwright when its server dies", async () => {
    const { code } = await run(fakeE2e(), {
      E2E_PORT: await freePort(),
      SKIP_BUILD: "1",
    });
    expect(code).toBe(1);
    expect(existsSync(join(dir, "runner.pid"))).toBe(true);
    await vi.waitFor(() => expect(alive("runner")).toBe(false), 5_000);
  });

  it("run-e2e fails when its server leaves cleanly before the tests finish", async () => {
    const { code, stderr } = await run(fakeE2e("/die-cleanly"), {
      E2E_PORT: await freePort(),
      SKIP_BUILD: "1",
    });
    expect(code).toBe(1);
    expect(stderr).toContain("E2E server exited during the run. Exit: 0.");
  });

  function fakeLighthouse() {
    fakeNext();
    write(
      "node_modules/chrome-launcher/index.js",
      `exports.launch = async () => ({ port: 1, kill: () =>
        require("node:fs").writeFileSync("chrome-stopped", "") });`,
    );
    write(
      "node_modules/lighthouse/index.js",
      `module.exports = async () => { throw new Error("audit failed"); };`,
    );
    return copyScript("run-lighthouse.mjs");
  }

  it("run-lighthouse refuses a port something else is serving", async () => {
    const { server, port } = await listen();
    try {
      const { code, stderr } = await run(fakeLighthouse(), {
        LIGHTHOUSE_PORT: port,
      });
      expect(code).toBe(1);
      expect(stderr).toContain("set LIGHTHOUSE_PORT to a free port");
      expect(existsSync(join(dir, "server.pid"))).toBe(false);
    } finally {
      server.close();
    }
  });

  it("run-lighthouse stops its server and Chrome when an audit throws", async () => {
    const { code, stderr } = await run(fakeLighthouse(), {
      LIGHTHOUSE_PORT: await freePort(),
    });
    expect(code).toBe(1);
    expect(stderr).toContain("audit failed");
    expect(existsSync(join(dir, "chrome-stopped"))).toBe(true);
    await vi.waitFor(() => expect(alive("server")).toBe(false), 5_000);
  });
});
