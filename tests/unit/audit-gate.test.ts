import { afterEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error Build scripts are plain JavaScript.
import * as gate from "../../scripts/audit-gate.mjs";

const { findPublishedFix, staleExceptions } = gate;

afterEach(() => vi.unstubAllGlobals());

describe("audit gate", () => {
  it("calls an exception stale once its advisory no longer blocks", () => {
    const accepted = [{ id: "GHSA-kept" }, { id: "GHSA-downgraded" }];
    expect(staleExceptions(accepted, [{ id: "GHSA-kept" }])).toEqual([
      { id: "GHSA-downgraded" },
    ]);
  });

  it.each([
    {
      name: "never offers a release below the vulnerable range",
      range: ">=0.5.9 <=0.6.0",
      installed: ["0.6.0"],
      published: ["0.5.7", "0.5.9", "0.6.0"],
      outcome: { version: null },
    },
    {
      name: "offers the lowest release above a nested copy",
      range: ">=0.5.9 <=0.6.0",
      installed: ["0.5.9"],
      published: ["0.5.7", "0.6.0", "0.6.1", "0.7.0"],
      outcome: { version: "0.6.1" },
    },
    {
      name: "needs a release that fixes every installed copy",
      range: ">=1.0.0 <1.2.3 || >=2.0.0 <2.1.0",
      installed: ["1.1.0", "2.0.5"],
      published: ["1.2.3", "2.1.0"],
      outcome: { version: "2.1.0" },
    },
    {
      name: "says so when it can't read an installed version",
      range: "<1.0.0",
      installed: [],
      published: ["1.0.0"],
      outcome: {
        skipped: true,
        reason: "could not read the installed version",
      },
    },
  ])("$name", async ({ range, installed, published, outcome }) => {
    vi.stubGlobal("fetch", async () =>
      Response.json({
        versions: Object.fromEntries(published.map((v) => [v, {}])),
      }),
    );
    const nodes = installed.map(
      (_, i) => `node_modules/host${i}/node_modules/dep`,
    );
    const packages = Object.fromEntries(
      nodes.map((node, i) => [node, { version: installed[i] }]),
    );
    expect(
      await findPublishedFix({ package: "dep", range, nodes }, packages),
    ).toEqual(outcome);
  });
});
