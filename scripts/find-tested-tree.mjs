#!/usr/bin/env node
// Finds which CI checks already passed on exactly the files checked out here,
// so a push to main can skip them. Run by the "Tested tree" job in
// .github/workflows/ci.yml.
//
// Verify and the engine jobs each leave a marker, an artifact named after the
// git tree they passed on. For a pull request that is its merge with the base,
// not its head. An output is set only when a run that left a marker for this
// tree also finished that job successfully, in its latest attempt. Anything
// else, an API error included, leaves it unset, and the job runs.

import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const WORKFLOW = "CI";
// Each is one request. More than a few runs on the same files is unusual.
const MAX_RUNS = 5;

/** The commit whose CI run passed `check` on the files in `tree`, or null. */
export async function findPass(api, { marker, check, tree }) {
  const { artifacts } = await api(
    `actions/artifacts?name=passed-${marker}-${tree}&per_page=100`,
  );
  const runs = artifacts
    .filter(
      ({ expired, workflow_run: run }) =>
        // Markers from forks don't count, nor do any GitHub describes in part.
        expired === false &&
        run?.id &&
        run.head_sha &&
        run.repository_id &&
        run.head_repository_id === run.repository_id,
    )
    .map(({ workflow_run: run }) => run);

  for (const run of runs.slice(0, MAX_RUNS)) {
    // The run that left the marker, not any run on its commit: the marker is
    // saved before the job ends, and one commit can be tested as several
    // merges with different files.
    const { jobs } = await api(
      `actions/runs/${run.id}/jobs?filter=latest&per_page=100`,
    );
    const passed = jobs.some(
      (job) =>
        job.name === check &&
        job.workflow_name === WORKFLOW &&
        job.conclusion === "success",
    );
    if (passed) return run.head_sha;
  }
  return null;
}

async function main() {
  const { GITHUB_API_URL, GITHUB_REPOSITORY, GH_TOKEN } = process.env;
  const api = async (path) => {
    const response = await fetch(
      `${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/${path}`,
      {
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${GH_TOKEN}`,
        },
        signal: AbortSignal.timeout(20_000),
      },
    );
    if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
    return response.json();
  };
  const tree = execFileSync("git", ["rev-parse", "HEAD^{tree}"], {
    encoding: "utf8",
  }).trim();

  const say = (line) => {
    console.log(line);
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- ${line}\n`);
  };
  const passed = async (marker, check) => {
    try {
      const head = await findPass(api, { marker, check, tree });
      say(
        head
          ? `${check} passed on these files at \`${head}\`.`
          : `${check} hasn't passed on these files.`,
      );
      return Boolean(head);
    } catch (error) {
      say(`${check}: couldn't tell (${error.message}).`);
      return false;
    }
  };

  const [verify, firefox, webkit] = await Promise.all([
    passed("verify", "Verify"),
    passed("firefox", "E2E (firefox)"),
    passed("webkit", "E2E (webkit)"),
  ]);
  const engines = firefox && webkit;
  if (verify) appendFileSync(process.env.GITHUB_OUTPUT, "verify=true\n");
  if (engines) appendFileSync(process.env.GITHUB_OUTPUT, "engines=true\n");
  say(
    `Verify ${verify ? "is skipped" : "runs"}. Firefox and WebKit ${engines ? "are skipped" : "both run once Verify passes"}.`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main();
