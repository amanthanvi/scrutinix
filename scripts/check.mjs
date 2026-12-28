import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { availableParallelism, loadavg, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// `npm run check`: the checks CI's Verify job runs one after another, side by
// side, with one line each and the output of only those that failed. Every
// check runs even after a failure, so one run reports everything there is to
// fix. `--fast` stops before the build. Lighthouse stays out: its score
// drops on a busy machine.

const TAIL_LINES = 60;
// Vitest starts a worker per core by default, and three suites run at once.
const VITEST = ["--run", "--maxWorkers=4"];

const FAST = [
  { name: "lint" },
  { name: "typecheck" },
  { name: "test:unit", args: VITEST },
  { name: "test:dom", args: VITEST },
  { name: "test:integration", args: VITEST },
  { name: "format:check" },
];
const BUILT = [
  // Lint and typecheck read the types a build writes to .next.
  { name: "build", after: ["lint", "typecheck"] },
  { name: "test:e2e", after: ["build"], needs: ["build"] },
  { name: "check:bundle", after: ["build"], needs: ["build"] },
  { name: "check:trace", after: ["build"], needs: ["build"] },
];

/**
 * Run `tasks` in order, at most `jobs` at a time. A task waits for those in
 * `after` to finish and is skipped unless those in `needs` passed. `run`
 * resolves to whether a task passed. Returns each task's outcome.
 */
export async function runTasks(tasks, { jobs, run }) {
  const outcomes = new Map();
  const waiting = [...tasks];
  const running = new Set();
  while (waiting.length > 0 || running.size > 0) {
    for (const task of [...waiting]) {
      if (running.size >= jobs) break;
      if (task.after?.some((name) => !outcomes.has(name))) continue;
      waiting.splice(waiting.indexOf(task), 1);
      if (task.needs?.some((name) => outcomes.get(name) !== "passed")) {
        outcomes.set(task.name, "skipped");
        continue;
      }
      const work = run(task).then((passed) => {
        outcomes.set(task.name, passed ? "passed" : "failed");
        running.delete(work);
      });
      running.add(work);
    }
    if (running.size > 0) await Promise.race(running);
  }
  return outcomes;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer().once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function main() {
  const fast = process.argv.includes("--fast");
  const logs = mkdtempSync(path.join(tmpdir(), "scrutinix-check-"));
  const env = {
    ...process.env,
    NO_COLOR: "1",
    // The build above serves the browser tests.
    SKIP_BUILD: "1",
  };
  const children = new Set();
  let stoppedWith = 0;
  // Each check runs in a process group of its own, so that stopping it also
  // stops the servers and browsers it started.
  const stop = (child, signal) => {
    try {
      if (process.platform === "win32") child.kill(signal);
      else process.kill(-child.pid, signal);
    } catch {
      // Already gone.
    }
  };
  for (const [signal, code] of [
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ]) {
    process.once(signal, () => {
      stoppedWith = code;
      for (const child of children) stop(child, signal);
      setTimeout(() => {
        for (const child of children) stop(child, "SIGKILL");
      }, 5_000).unref();
    });
  }
  // `npm run` names its own script, which also starts where npm is npm.cmd.
  const npm = process.env.npm_execpath
    ? [process.execPath, process.env.npm_execpath]
    : ["npm"];

  const run = async ({ name, args = [] }) => {
    // Chosen as the tests start, so other worktrees can check at once.
    const port =
      name === "test:e2e" && !process.env.E2E_PORT
        ? { E2E_PORT: String(await freePort()) }
        : {};
    if (stoppedWith) return false;
    return new Promise((resolve) => {
      const started = performance.now();
      const [command, ...first] = npm;
      const child = spawn(
        command,
        [...first, "run", "--silent", name, "--", ...args],
        {
          env: { ...env, ...port },
          stdio: ["ignore", "pipe", "pipe"],
          detached: process.platform !== "win32",
        },
      );
      children.add(child);
      let output = "";
      child.stdout.on("data", (chunk) => (output += chunk));
      child.stderr.on("data", (chunk) => (output += chunk));
      child.on("error", (error) => (output += error.message));
      child.on("close", (code) => {
        children.delete(child);
        if (stoppedWith) return resolve(false);
        const log = path.join(logs, `${name.replace(":", "-")}.log`);
        writeFileSync(log, output);
        const seconds = ((performance.now() - started) / 1_000).toFixed(1);
        console.log(`${code === 0 ? "pass" : "FAIL"}  ${name}  ${seconds}s`);
        if (code !== 0) {
          console.log(
            output.trimEnd().split("\n").slice(-TAIL_LINES).join("\n"),
          );
          console.log(`Full output: ${log}\n`);
        }
        resolve(code === 0);
      });
    });
  };

  // Other worktrees may be building. A machine with more work than cores
  // gets two checks at a time, so that slow tests don't time out.
  const cores = availableParallelism();
  const jobs = loadavg()[0] > cores ? 2 : Math.min(4, Math.ceil(cores / 2));
  const started = performance.now();
  const outcomes = await runTasks(fast ? FAST : [...FAST, ...BUILT], {
    jobs,
    run,
  });
  if (stoppedWith) process.exit(stoppedWith);
  const named = (outcome) =>
    [...outcomes].filter(([, was]) => was === outcome).map(([name]) => name);
  const failed = named("failed");
  const skipped = named("skipped");
  console.log(
    [
      `${named("passed").length} of ${outcomes.size} checks passed in ${((performance.now() - started) / 1_000).toFixed(0)}s.`,
      failed.length > 0 && `Failed: ${failed.join(", ")}.`,
      skipped.length > 0 && `Not run: ${skipped.join(", ")}.`,
    ]
      .filter(Boolean)
      .join(" "),
  );
  if (failed.length > 0) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
