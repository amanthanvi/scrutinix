import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

// @ts-expect-error -- plain .mjs script without type declarations.
import { lintKeys } from "@/scripts/lint.mjs";

let root: string;
let files: Record<string, string>;

const write = (file: string, text: string) => {
  files[file] = text;
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
};
const keys = (): Map<string, string> =>
  lintKeys(
    root,
    Object.keys(files).filter((file) => !file.endsWith(".json")),
  );

/** The files whose key `change` moved: the ones `npm run lint` lints again. */
function relinted(change: () => void): string[] {
  const before = keys();
  change();
  return [...keys()]
    .filter(([file, key]) => before.get(file) !== key)
    .map(([file]) => file)
    .sort();
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "lint-keys-"));
  files = {};
  write(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: {
        module: "esnext",
        moduleResolution: "bundler",
        baseUrl: ".",
        paths: { "@/*": ["./*"] },
      },
      include: ["**/*.ts", "**/*.tsx"],
    }),
  );
  write("eslint.config.mjs", "export default [];");
  write("lib/save.ts", "export function save() {}");
  write("lib/index.ts", 'export { save } from "./save";');
  write("lib/lazy.ts", 'export const load = () => import("@/lib/save");');
  write("app/page.tsx", 'import { save } from "@/lib/index";\nsave();');
  write("lib/other.ts", "export const other = 1;");
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("lintKeys", () => {
  it("lints a changed file again with everything that imports it, however far away", () => {
    expect(
      relinted(() => write("lib/save.ts", "export async function save() {}")),
    ).toEqual(["app/page.tsx", "lib/index.ts", "lib/lazy.ts", "lib/save.ts"]);
  });

  it("leaves files that don't import the change alone", () => {
    expect(relinted(() => write("app/page.tsx", "export default 1;"))).toEqual([
      "app/page.tsx",
    ]);
    expect(relinted(() => {})).toEqual([]);
  });

  it("follows import cycles", () => {
    write("lib/a.ts", 'import "./b";');
    write("lib/b.ts", 'import "./a";');
    expect(
      relinted(() => write("lib/a.ts", 'import "./b";\nexport {};')),
    ).toEqual(["lib/a.ts", "lib/b.ts"]);
  });

  it("notices an import that starts to resolve", () => {
    write("lib/early.ts", 'import "./late";');
    expect(relinted(() => write("lib/late.ts", "export {};"))).toEqual([
      "lib/early.ts",
      "lib/late.ts",
    ]);
  });

  it("lints every file again when something a global is typed from changes", () => {
    write(
      "types/save.d.ts",
      'import type { save } from "@/lib/save";\ndeclare global {\n  var saveNow: typeof save;\n}',
    );
    write("lib/caller.ts", "saveNow();");
    expect(
      relinted(() => write("lib/save.ts", "export async function save() {}")),
    ).toContain("lib/caller.ts");
  });

  it.each([
    ["the lint rules", "eslint.config.mjs", "export default [{}];"],
    ["the dependencies", "package-lock.json", "{}"],
    ["ambient types", "lib/env.d.ts", "declare const env: string;"],
    [
      "a declare global block",
      "lib/other.ts",
      "export {};\ndeclare global {\n  var x: 1;\n}",
    ],
    ["the list of routes", "app/about/page.tsx", "export default 1;"],
  ])("lints every file again when %s change", (_what, file, text) => {
    const every = keys().size;
    const again = relinted(() => write(file, text));
    expect(again.length).toBeGreaterThanOrEqual(every);
  });
});
