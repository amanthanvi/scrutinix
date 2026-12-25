import fs from "node:fs/promises";
import path from "node:path";

import { launch } from "chrome-launcher";
import lighthouse from "lighthouse";

import { startNext } from "./next-server.mjs";

const OUTPUT_DIR = path.join(process.cwd(), ".lighthouseci");
const CATEGORIES = ["performance", "accessibility", "best-practices", "seo"];
// The other two categories are printed, never enforced.
const MINIMUMS = { performance: 0.9, accessibility: 0.95 };
// A single Lighthouse sample swings by several points on shared CI runners,
// so each category is judged on the median of an odd number of runs.
const RUNS = 3;

const { url } = await startNext({
  name: "Lighthouse",
  // LIGHTHOUSE_PORT lets parallel worktrees audit without contending for 3000.
  port: process.env.LIGHTHOUSE_PORT || "3000",
  portVariable: "LIGHTHOUSE_PORT",
});

const chrome = await launch({
  chromePath: process.env.CHROME_PATH?.trim() || undefined,
  chromeFlags: ["--headless=new", "--no-sandbox", "--disable-gpu"],
});
process.once("exit", () => {
  try {
    chrome.kill();
  } catch {
    // Its temporary profile can outlast it; that's no reason to fail.
  }
});

await fs.mkdir(OUTPUT_DIR, { recursive: true });

const runs = [];
for (let run = 1; run <= RUNS; run += 1) {
  const result = await lighthouse(url, {
    port: chrome.port,
    logLevel: "error",
    output: "json",
    onlyCategories: CATEGORIES,
  });
  if (!result?.report || !result.lhr) {
    throw new Error(`Lighthouse run ${run} did not return a report.`);
  }

  const reportPath = path.join(OUTPUT_DIR, `lhr-${Date.now()}-run${run}.json`);
  await fs.writeFile(reportPath, result.report, "utf8");
  console.log(`Saved Lighthouse report ${run}/${RUNS} to ${reportPath}`);
  runs.push(result.lhr);
}

let failed = false;
for (const category of CATEGORIES) {
  const scores = runs
    .map((lhr) => lhr.categories[category]?.score ?? 0)
    .sort((a, b) => a - b);
  const median = scores[Math.floor(RUNS / 2)];
  const minimum = MINIMUMS[category];
  const listed = scores.map((score) => score.toFixed(2)).join(", ");
  console.log(
    `${category}: ${median.toFixed(2)} median of [${listed}]${minimum ? ` (minimum ${minimum.toFixed(2)})` : ""}`,
  );
  if (median < minimum) {
    console.error(`${category} fell below ${minimum.toFixed(2)}.`);
    failed = true;
  }
}

process.exit(failed ? 1 : 0);
