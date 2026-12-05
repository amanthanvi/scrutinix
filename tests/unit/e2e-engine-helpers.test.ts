import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const E2E_DIR = join(process.cwd(), "tests/e2e");

/** Specs may not drive Tab or DevTools themselves; helpers.ts owns those. */
const FORBIDDEN_IN_SPECS: { pattern: RegExp; fix: string }[] = [
  {
    pattern: /\.keyboard\.press\(\s*["'](?:Alt\+)?(?:Shift\+)?Tab["']\s*\)/,
    fix: "pressTab(page) / pressShiftTab(page) from tests/e2e/helpers.ts",
  },
  {
    pattern: /\.newCDPSession\s*\(/,
    fix: "pageAtDefaultTextSize(...) from tests/e2e/helpers.ts (no DevTools in specs)",
  },
];

function specFiles(): string[] {
  return readdirSync(E2E_DIR)
    .filter((name) => name.endsWith(".spec.ts"))
    .map((name) => join(E2E_DIR, name));
}

describe("e2e engine-portable helpers", () => {
  it("keeps Tab and DevTools out of specs (use helpers.ts)", () => {
    const violations: string[] = [];

    for (const file of specFiles()) {
      const source = readFileSync(file, "utf8");
      const relative = file.slice(process.cwd().length + 1);
      for (const { pattern, fix } of FORBIDDEN_IN_SPECS) {
        if (pattern.test(source)) {
          violations.push(`${relative}: use ${fix}`);
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it("keeps pressTab, pressShiftTab, and the text-size fixture in helpers", () => {
    const helpers = readFileSync(join(E2E_DIR, "helpers.ts"), "utf8");
    expect(helpers).toMatch(/export async function pressTab\b/);
    expect(helpers).toMatch(/export async function pressShiftTab\b/);
    expect(helpers).toMatch(/pageAtDefaultTextSize:\s*async\s*\(/);
    expect(helpers).toMatch(/\.newCDPSession\s*\(/);
  });
});
