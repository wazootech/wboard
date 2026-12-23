import { expect, test } from "bun:test";
import type { RunRecord } from "@/core/run.ts";
import { GIT_FAILED, GIT_MISSING } from "@/core/scm/host-failures.ts";
import { readTaskFailures } from "@/hosted/spend.ts";
import { failureSaid } from "@/host/failures.ts";
import { ensureWorktree } from "@/host/launch.ts";
import { LOST } from "@/presence/run-wire.ts";
import type { PresenceStub } from "@/worker/route.ts";
import { failureLines, NOT_SHOWN, shownReason } from "@/worker/run-failure.ts";
import { handleRuns } from "@/worker/runs-route.ts";
import { session, world } from "./fixtures/run-world.ts";

const TASK = "acme/app#7";
const run = (id: string, over: Partial<RunRecord>) => session({ id, task: TASK, intentKey: id, ...over });
const failed = run("ws_1", { state: "failed", reason: LOST });

/** read is the lines the route answers for `runs`, with `repos` naming each run's repository. */
async function read(runs: RunRecord[], repos?: Parameters<typeof handleRuns>[6]) {
  const store = world().sessions;
  for (const each of runs) store.add(each);
  const fetch = (request: Request) => handleRuns(request, store, undefined, undefined, undefined, undefined, repos);
  return (await readTaskFailures("acme", { fetch } as unknown as PresenceStub)).data;
}

test("the route names each line's repository, and reads review runs too (#536)", async () => {
  const keys = ["key_1"];
  expect((await read([failed], () => ({ repo: "repo_1", keys }))).get(TASK)).toEqual({ why: LOST, keys });
  // A review that ran after the writer failed takes the line away, and only the review runs hold it.
  const later = { review: {} as RunRecord["review"], state: "completed" as const, startedAt: failed.startedAt + 1 };
  expect((await read([failed, run("ws_2", later)])).size).toBe(0);
});

test("a stopped writer shows nothing, whether its state or its reason says so (#536)", () => {
  expect(failureLines([run("ws_2", { state: "stopped", reason: LOST })])).toEqual({});
  expect(failureLines([run("ws_2", { state: "failed", reason: "stopped" })])).toEqual({});
});

test("a missing command's sentence names one harness, not two (#536)", () => {
  const other = "this host has no headless command for claude; add host.runs.codex to wboard.yml";
  expect(shownReason(other)).toBe(NOT_SHOWN);
});

test("a host with no git says so, and the card shows it (#536)", () => {
  const said = (stderr: string) => {
    const place = { repoDir: "repo", worktree: "tree", branch: "wboard-7" };
    const exec = () => ({ code: 127, stderr });
    try {
      ensureWorktree(place, exec, () => false);
    } catch (error) {
      return failureSaid("hr_1", error, () => {});
    }
  };
  expect(said("git: command not found")).toBe(GIT_MISSING);
  // A shell inside git, as a hook's, not finding git on its own PATH: the host has git, which ran it.
  expect(said("sh: git: command not found")).toBe(GIT_FAILED);
  expect(said("fatal: hook: git-lfs: command not found")).toBe(GIT_FAILED);
  expect(shownReason(GIT_MISSING, "desk")).toBe(GIT_MISSING);
});
