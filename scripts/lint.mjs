import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";

// `npm run lint`: ESLint over the files whose result could have changed
// since they last passed. ESLint's own --cache looks at one file at a time,
// but no-floating-promises reads types through imports: make a function
// async and that cache still calls its untouched callers clean. So a file is
// skipped only while it and everything it imports are unchanged.
//
// CI, and any run with arguments (`npm run lint -- --fix`), lints every file.

const CACHE = "node_modules/.cache/lint.json";
const LINTED = /\.(?:[cm]?[jt]s|[jt]sx)$/;
// A change to one of these can change the result of any file.
const SETUP = ["eslint.config.mjs", "tsconfig.json", "package-lock.json"];
const AMBIENT = /\.d\.[cm]?ts$/;
const AMBIENT_BLOCK = /^\s*declare\s+(?:global|module)\b/m;

const hash = (parts) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");

/**
 * A key for each file in `files` (paths relative to `root`), covering the
 * file, everything in the repository it imports, directly or not, and what
 * applies to every file: the setup above, ambient types, and the list of
 * routes, which @next/next/no-html-link-for-pages reads.
 */
export function lintKeys(root, files) {
  const read = (file) => {
    const full = path.join(root, file);
    return existsSync(full) ? readFileSync(full, "utf8") : null;
  };
  const configPath = path.join(root, "tsconfig.json");
  const config = ts.parseJsonConfigFileContent(
    ts.readConfigFile(configPath, ts.sys.readFile).config ?? {},
    ts.sys,
    root,
  );
  const resolutions = ts.createModuleResolutionCache(
    root,
    (name) => name,
    config.options,
  );
  const relative = (file) =>
    path.relative(root, file).split(path.sep).join("/");
  const inRepository = (file) =>
    !file.startsWith("../") && !file.includes("node_modules/");

  const nodes = new Map();
  const visit = (file) => {
    if (nodes.has(file)) return;
    const text = read(file) ?? "";
    const node = { text: hash(text), ambient: false, imports: [] };
    node.ambient = AMBIENT.test(file) || AMBIENT_BLOCK.test(text);
    nodes.set(file, node);
    if (!LINTED.test(file)) return;
    const info = ts.preProcessFile(text, true, true);
    for (const { fileName } of [
      ...info.importedFiles,
      ...info.referencedFiles,
    ]) {
      const found = ts.resolveModuleName(
        fileName,
        path.join(root, file),
        config.options,
        ts.sys,
        resolutions,
      ).resolvedModule;
      if (!found) continue;
      const target = relative(found.resolvedFileName);
      if (!inRepository(target)) continue;
      node.imports.push(target);
      visit(target);
    }
  };
  // tsconfig.json also names generated types under .next.
  for (const file of config.fileNames.map(relative)) visit(file);
  for (const file of files) visit(file);

  // The files given and everything they import, directly or not.
  const contents = (from) => {
    const reached = new Set(from);
    for (const next of reached)
      for (const target of nodes.get(next).imports) reached.add(target);
    return [...reached].sort().map((file) => [file, nodes.get(file).text]);
  };
  const ambient = [...nodes].filter(([, node]) => node.ambient);
  const everywhere = hash([
    process.version,
    SETUP.map(read),
    files.filter((file) => file.startsWith("app/")).sort(),
    // A global's type can come from what its declaration imports.
    contents(ambient.map(([file]) => file)),
  ]);
  return new Map(
    files.map((file) => [file, hash([everywhere, contents([file])])]),
  );
}

async function main() {
  const root = process.cwd();
  const args = process.argv.slice(2);
  if (args.length > 0 || process.env.CI) {
    const eslint = path.join(
      path.dirname(
        createRequire(import.meta.url).resolve("eslint/package.json"),
      ),
      "bin/eslint.js",
    );
    const run = spawnSync(process.execPath, [eslint, ".", ...args], {
      stdio: "inherit",
    });
    process.exit(run.status ?? 1);
  }

  const listed = spawnSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  if (listed.status !== 0) throw new Error("git ls-files failed.");
  const files = [...new Set(listed.stdout.split("\0"))].filter(
    (file) => LINTED.test(file) && existsSync(file),
  );

  let passed = {};
  try {
    passed = JSON.parse(readFileSync(CACHE, "utf8"));
  } catch {
    // No earlier run in this checkout.
  }
  const keys = lintKeys(root, files);
  const stale = files.filter((file) => passed[file] !== keys.get(file));

  let failed = false;
  const unclean = new Set();
  if (stale.length > 0) {
    // One program for the run, as the ESLint command does.
    process.env.TSESTREE_SINGLE_RUN = "true";
    const { ESLint } = await import("eslint");
    const eslint = new ESLint({ warnIgnored: false });
    const results = await eslint.lintFiles(stale);
    for (const result of results) {
      if (result.messages.length > 0)
        unclean.add(
          path.relative(root, result.filePath).split(path.sep).join("/"),
        );
      failed ||= result.errorCount > 0;
    }
    const report = await (
      await eslint.loadFormatter("stylish")
    ).format(results);
    if (report) console.log(report);
  }

  // A file with an error or a warning is linted, and reported, every time.
  // So is one that changed, or whose imports did, while ESLint ran: what it
  // read may not be what the key describes.
  const after = stale.length > 0 ? lintKeys(root, files) : keys;
  const settled = [...keys].filter(
    ([file, key]) => !unclean.has(file) && after.get(file) === key,
  );
  mkdirSync(path.dirname(CACHE), { recursive: true });
  writeFileSync(CACHE, JSON.stringify(Object.fromEntries(settled)));
  console.log(
    `Linted ${stale.length} of ${files.length} files. The rest are unchanged since they passed.`,
  );
  if (failed) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
