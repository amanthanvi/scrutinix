import { describe, expect, it } from "vitest";

// @ts-expect-error -- plain .mjs script without type declarations.
import { runTasks } from "@/scripts/check.mjs";

type Task = { name: string; after?: string[]; needs?: string[] };

/** Run `tasks`, failing those named, and record what overlapped. */
async function trace(tasks: Task[], jobs: number, failing: string[] = []) {
  const events: string[] = [];
  let running = 0;
  let most = 0;
  const outcomes: Map<string, string> = await runTasks(tasks, {
    jobs,
    run: async ({ name }: Task) => {
      events.push(`start ${name}`);
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      events.push(`end ${name}`);
      return !failing.includes(name);
    },
  });
  return { events, most, outcomes: Object.fromEntries(outcomes) };
}

describe("runTasks", () => {
  it("runs checks side by side, up to the limit", async () => {
    const tasks = ["a", "b", "c", "d", "e"].map((name) => ({ name }));
    expect((await trace(tasks, 3)).most).toBe(3);
    expect((await trace(tasks, 1)).most).toBe(1);
  });

  it("starts a check only after those it waits for, pass or fail", async () => {
    const tasks = [{ name: "lint" }, { name: "build", after: ["lint"] }];
    const { events, outcomes } = await trace(tasks, 4, ["lint"]);
    expect(events.indexOf("end lint")).toBeLessThan(
      events.indexOf("start build"),
    );
    expect(outcomes).toEqual({ lint: "failed", build: "passed" });
  });

  it("runs everything else after a failure, but nothing that needs it", async () => {
    const { outcomes } = await trace(
      [
        { name: "build" },
        { name: "e2e", after: ["build"], needs: ["build"] },
        { name: "report", after: ["e2e"], needs: ["e2e"] },
        { name: "unit" },
      ],
      1,
      ["build"],
    );
    expect(outcomes).toEqual({
      build: "failed",
      e2e: "skipped",
      report: "skipped",
      unit: "passed",
    });
  });
});
