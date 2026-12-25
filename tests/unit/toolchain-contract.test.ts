import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import packageJson from "@/package.json";

const major = (version: string) => version.match(/\d+/)?.[0];

describe("Node toolchain contract", () => {
  it("keeps the runtime, engine and typings on .nvmrc's Node major", () => {
    const node = major(readFileSync(".nvmrc", "utf8"));
    expect(node).toBeDefined();
    expect({
      engine: major(packageJson.engines.node),
      types: major(packageJson.devDependencies["@types/node"]),
      runtime: major(process.versions.node),
    }).toEqual({ engine: node, types: node, runtime: node });
  });

  it("never runs onnxruntime's installer, which only downloads GPU libraries", () => {
    expect(packageJson.allowScripts["onnxruntime-node"]).toBe(false);
  });
});
