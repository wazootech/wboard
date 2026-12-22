import { parseTask } from "@/backend/managed-agents-map.ts";
import { readerFor } from "@/backend/review-policy/reader-for.ts";
import type { ReviewAction } from "@/backend/review-policy/record.ts";
import { STOPPED_ACTING } from "@/core/log/override.ts";
import type { RunRecord } from "@/core/run.ts";
import { githubChecksReader } from "@/github/checks.ts";
import { fixedDirectory } from "@/github/directory.ts";
import type { SyncDeps } from "@/worker/cloud-sync.ts";
import { actOnReview } from "@/worker/review-act.ts";
import { retryRecord } from "@/worker/verdict-retry.ts";

/**
 * Following up on reviews (#158): each sync acts on verdicts a past sync left, fails over a claim whose sync died, and
 * checks the deploy of what wboard merged.
 */

/**
 * DEPLOY_SETTLE_MS is how long after the merge green checks on the merge commit do not yet count as passed: a late App
 * (Workers Builds, say) may not have created its check yet, and its empty queued suite looks like an idle App's (#170).
 */
export const DEPLOY_SETTLE_MS = 2 * 60_000;

/** ACT_STALE_MS is how long a claim may stay unfinished before a person takes over. */
export const ACT_STALE_MS = 10 * 60_000;

/** DEPLOY_WAIT_MS is how long wboard waits for the checks on a merge commit before it calls them unavailable. */
export const DEPLOY_WAIT_MS = 60 * 60_000;

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** finish ends an action under its own claim, so only the claim's holder or this follow-up changes it. */
const finish = (deps: SyncDeps, reviewer: RunRecord, action: ReviewAction, change: Partial<ReviewAction>) =>
  deps.internal.update(reviewer.id, { act: { ...action, stage: "done", ...change } });

/**
 * checkDeploy reads the checks on a merge commit, suites included (#170): passed once all pass and none is still to
 * come, no sooner than DEPLOY_SETTLE_MS after the merge, and failed once one fails. Checks still running, cancelled,
 * or not there at all wait; past DEPLOY_WAIT_MS they are unavailable, neither passed nor failed, and a person looks.
 */
async function checkDeploy(deps: SyncDeps, reviewer: RunRecord, action: ReviewAction): Promise<void> {
  const ref = parseTask(reviewer.task);
  if (!deps.review || !ref || !action.mergeSha)
    return void (await finish(deps, reviewer, action, { deploy: "failed" }));
  const sha = action.mergeSha;
  const state = await readerFor(deps.review, ref.repo)
    .then((read) => {
      const directory = fixedDirectory(`${ref.owner}/${ref.repo}`);
      return githubChecksReader({ ...read, directory }).readChecks({ repo: directory.ref, id: sha }, null);
    })
    .then((checks) => (checks.state === "present" ? checks.value : checks.state))
    .catch(() => "pending" as const);
  const settling = deps.now() - action.at < DEPLOY_SETTLE_MS;
  if (state === "passed" && !settling) await finish(deps, reviewer, action, { deploy: "passed" });
  else if (state === "failed") await finish(deps, reviewer, action, { deploy: "failed" });
  else if (deps.now() - action.at > DEPLOY_WAIT_MS) await finish(deps, reviewer, action, { deploy: "unavailable" });
}

async function followUp(deps: SyncDeps, reviewer: RunRecord): Promise<void> {
  const action = reviewer.review?.action;
  if (!action) return actOnReview(deps, reviewer);
  // A failed retry is logged and never stops the deploy check; the next sweep tries again.
  await retryRecord(deps, reviewer).catch((error) => console.error("wboard verdict:", errorText(error)));
  if (action.stage === "acting") {
    if (deps.now() - action.at <= ACT_STALE_MS) return;
    // A claim the delegation refused (#438) was already a person's: its reason stands.
    const stopped = `${STOPPED_ACTING}; check the pull request`;
    const reason = action.mergeRefused ? action.reason : stopped;
    return void (await finish(deps, reviewer, action, { outcome: "human", reason }));
  }
  if (action.deploy === "pending") await checkDeploy(deps, reviewer, action);
}

/** sweepActions follows up on each recent reviewer that still needs wboard. One failure does not stop the rest. */
export async function sweepActions(deps: SyncDeps): Promise<void> {
  if (!deps.review) return;
  for (const reviewer of await deps.internal.unacted(deps.adapter.id)) {
    if (reviewer.adapter !== deps.adapter.id) continue;
    await followUp(deps, reviewer).catch((error) => console.error("wboard act:", reviewer.id, errorText(error)));
  }
}
