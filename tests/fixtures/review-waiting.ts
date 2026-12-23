import { syncOrg } from "@/worker/cloud-sync.ts";
import { RunEvents } from "@/worker/run-events.ts";
import { RunStore } from "@/worker/runs.ts";
import { mergeCheckFor } from "@/worker/merge-grant.ts";
import { type CheckRun, type FakeGitHubOptions, GREEN } from "./fake-github.ts";
import { reviewed } from "./review-acting.ts";
import { TASK } from "./review-world.ts";

/** Reviewed is a world whose reviewer is running. */
export type Reviewed = Awaited<ReturnType<typeof reviewed>>;

/** CANCELLED is a check run that was cancelled, so the checks are unavailable. */
export const CANCELLED: CheckRun[] = [{ ...GREEN[0]!, conclusion: "cancelled" }];
/** RED is a failed check run. */
export const RED: CheckRun[] = [{ ...GREEN[0]!, conclusion: "failure" }];

/** waiting is a passed review that met cancelled checks, with its events logged, after `sweeps` syncs. */
export async function waiting(
  sweeps = 1,
  together = false,
  before: (r: Reviewed) => unknown = () => {},
  github: FakeGitHubOptions = { runs: CANCELLED },
) {
  const r = await reviewed(github);
  await before(r);
  const events = new RunEvents(
    r.log,
    () => "prof_ada",
    () => undefined,
  );
  const merging = mergeCheckFor(() => r.delegations);
  const store = new RunStore(r.sql, () => r.now.at, events, undefined, merging);
  r.deps.internal.update = async (id, change) => store.update(id, change);
  r.say("fake_2", "merge");
  if (together) await Promise.all([syncOrg(r.deps), syncOrg({ ...r.deps })]);
  for (let i = 0; i < sweeps; i++) await syncOrg(r.deps);
  const run = r.reviewers()[0]!;
  const gates = () => r.log.range(0, 500).filter((e) => e.kind === "gate_decided");
  const saved = () => r.verdicts.forWorkItem(TASK);
  const settle = async (runs: CheckRun[], later = 60_000) => {
    r.gh.options.runs = runs;
    r.now.at += later;
    await syncOrg(r.deps);
  };
  return { ...r, run, gates, saved, settle };
}
