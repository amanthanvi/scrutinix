import { describe, expect, it } from "vitest";

// @ts-expect-error -- plain .mjs script without type declarations.
import { findPass } from "@/scripts/find-tested-tree.mjs";

const TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const HEAD = "0b52fb887754fc29fd59c4ffbbdf6c554e77de64";
const OTHER = "1a23cf0fd22a14f99a56002e055ce259dc79a0de";

/** A marker left by CI run `id`. */
function marker(
  id: number,
  { expired = false, fork = false, head = HEAD } = {},
) {
  return {
    expired,
    workflow_run: {
      id,
      head_sha: head,
      repository_id: 1,
      head_repository_id: fork ? 2 : 1,
    },
  };
}

function job(conclusion: string | null, name = "Verify", workflow = "CI") {
  return { name, workflow_name: workflow, conclusion };
}

/** Looks for Verify's pass on TREE. `jobs` holds each run's latest jobs. */
async function find(artifacts: unknown, jobs: Record<number, unknown> = {}) {
  const asked: string[] = [];
  const api = async (path: string) => {
    asked.push(path);
    const run = /^actions\/runs\/(\d+)\/jobs\?filter=latest&/.exec(path)?.[1];
    return run ? { jobs: jobs[Number(run)] } : { artifacts };
  };
  const options = { marker: "verify", check: "Verify", tree: TREE };
  const head = (await findPass(api, options)) as string | null;
  return { head, asked };
}

describe("Tested tree", () => {
  it("names the commit whose run passed on exactly these files", async () => {
    const { head, asked } = await find([marker(7)], { 7: [job("success")] });
    expect(head).toBe(HEAD);
    expect(asked[0]).toContain(`name=passed-verify-${TREE}&`);
  });

  it("finds nothing without a marker for these files", async () => {
    expect((await find([])).head).toBeNull();
  });

  it("ignores expired markers and markers from forks", async () => {
    const passed = { 7: [job("success")], 8: [job("success")] };
    const unusable = [
      marker(7, { expired: true }),
      marker(7, { fork: true }),
      { expired: false, workflow_run: null },
      // GitHub's schema makes these fields optional.
      { expired: false, workflow_run: { id: 7, head_sha: HEAD } },
      marker(7, { head: "" }),
      { workflow_run: marker(7).workflow_run },
    ];
    expect((await find(unusable, passed)).head).toBeNull();
    expect((await find([...unusable, marker(8)], passed)).head).toBe(HEAD);
  });

  // The marker is saved before the job ends, and one commit can be tested as
  // several merges, so a pass counts only from the run that left the marker.
  it("needs the run that left the marker to have passed", async () => {
    for (const conclusion of ["cancelled", "failure", null]) {
      const { head, asked } = await find([marker(7)], {
        7: [job(conclusion)],
        // The same commit, merged with another base, did pass.
        8: [job("success")],
      });
      expect(head).toBeNull();
      expect(asked.some((path) => path.includes("runs/8/"))).toBe(false);
    }
  });

  it("goes by the check's own job, in the CI workflow", async () => {
    const others = [
      job("failure"),
      job("success", "Audit"),
      job("success", "Verify", "Another workflow"),
    ];
    expect((await find([marker(7)], { 7: others })).head).toBeNull();
    expect((await find([marker(7)], { 7: [] })).head).toBeNull();
  });

  it("tries each run that left a marker for these files", async () => {
    const markers = [marker(9, { head: OTHER }), marker(7)];
    const { head } = await find(markers, {
      9: [job("cancelled")],
      7: [job("success")],
    });
    expect(head).toBe(HEAD);
  });

  it("throws on an answer it can't read, so that everything runs", async () => {
    await expect(find(undefined)).rejects.toThrow();
    await expect(find([marker(7)], {})).rejects.toThrow();
  });
});
