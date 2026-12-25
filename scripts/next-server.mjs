import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { connect } from "node:net";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const HOST = "127.0.0.1";
const TIMEOUT_MS = 60_000;
const POLL_INTERVAL_MS = 100;

/** Next's CLI in the checkout the script runs from. */
export const nextBin = createRequire(path.resolve("package.json")).resolve(
  "next/dist/bin/next",
);

function fail(message) {
  console.error(message);
  process.exit(1);
}

/**
 * startNext() takes any answer on the port for this checkout's server, so
 * with another checkout's server there the script would test that one.
 */
export async function refuseTakenPort(port, variable) {
  const taken = await new Promise((resolve) => {
    const probe = connect({ host: HOST, port: Number(port) });
    probe.once("connect", () => {
      probe.destroy();
      resolve(true);
    });
    probe.once("error", () => resolve(false));
  });
  if (taken) {
    fail(
      `Something else is serving ${HOST}:${port}. Leave it running and set ${variable} to a free port.`,
    );
  }
}

/**
 * Serves the production build and waits until it answers. The server stops
 * however the script ends, and the script fails if the server stops first.
 * Without a `portVariable`, `port` must be one the OS just handed out.
 */
export async function startNext({
  name,
  port,
  portVariable,
  env,
  stdio = "inherit",
}) {
  if (portVariable) await refuseTakenPort(port, portVariable);
  const server = spawn(
    process.execPath,
    [nextBin, "start", "--hostname", HOST, "--port", String(port)],
    { env, stdio },
  );

  let ready = false;
  let stopping = false;
  const stop = () => {
    stopping = true;
    server.kill("SIGTERM");
  };
  process.once("exit", stop);
  process.once("SIGINT", () => process.exit(130));
  process.once("SIGTERM", () => process.exit(143));
  // Killed by a signal, a server has no exit code. Leaving cleanly before
  // the script is done is a failure too.
  server.once("exit", (code, signal) => {
    if (stopping) return;
    console.error(
      `${name} server exited ${ready ? "during the run" : "before it was ready"}. Exit: ${signal ?? code}.`,
    );
    process.exit(code || 1);
  });

  const url = `http://${HOST}:${port}/`;
  const deadline = Date.now() + TIMEOUT_MS;
  while (Date.now() < deadline) {
    const response = await fetch(url, {
      method: "HEAD",
      headers: { accept: "text/html" },
      // Without a cap, a server that accepts and then stalls would hold one
      // poll past the deadline.
      signal: AbortSignal.timeout(2_000),
    }).catch(() => null);
    if (response?.ok) {
      ready = true;
      return { url, stop };
    }
    // Next holds requests until it can answer them, so this one is final.
    if (response) fail(`${name} server answered ${response.status} on ${url}`);
    await sleep(POLL_INTERVAL_MS);
  }
  fail(`Timed out waiting for ${url}`);
}
