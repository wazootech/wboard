import { parseTask } from "@/backend/managed-agents-map.ts";
import { readerFor } from "@/backend/review-policy/app-access.ts";
import { readChecks } from "@/backend/review-policy/ci.ts";
import type { ReviewAction } from "@/backend/review-policy/record.ts";
import type { SessionRecord } from "@/core/session.ts";
import type { SyncDeps } from "@/worker/cloud-sync.ts";
import { actOnReview } from "@/worker/review-act.ts";

/**
 * Following up on reviews (#158): each sync acts on verdicts a past sync left, fails over a claim whose sync died, and
 * checks the deploy of what wboard merged.
 */

/** ACT_STALE_MS is how long a claim may stay unfinished before a person takes over. */
export const ACT_STALE_MS = 10 * 60_000;

/** DEPLOY_WAIT_MS is how long wboard waits for the checks on a merge commit before it calls them unavailable. */
export const DEPLOY_WAIT_MS = 60 * 60_000;

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** finish ends an action under its own claim, so only the claim's holder or this follow-up changes it. */
const finish = (deps: SyncDeps, reviewer: SessionRecord, action: ReviewAction, change: Partial<ReviewAction>) =>
  deps.internal.update(reviewer.id, { act: { ...action, stage: "done", ...change } });

/**
 * checkDeploy reads the checks on a merge commit, suites included (#170): passed once all pass and none is still to
 * come, failed once one fails. Checks still running, cancelled, or not there at all wait; past DEPLOY_WAIT_MS they are
 * unavailable, neither passed nor failed, and a person looks.
 */
async function checkDeploy(deps: SyncDeps, reviewer: SessionRecord, action: ReviewAction): Promise<void> {
  const ref = parseTask(reviewer.task);
  if (!deps.review || !ref || !action.mergeSha)
    return void (await finish(deps, reviewer, action, { deploy: "failed" }));
  const sha = action.mergeSha;
  const state = await readerFor(deps.review, ref.repo)
    .then((read) => readChecks(read, ref, sha))
    .catch(() => "pending" as const);
  if (state === "green") await finish(deps, reviewer, action, { deploy: "passed" });
  else if (state === "red") await finish(deps, reviewer, action, { deploy: "failed" });
  else if (deps.now() - action.at > DEPLOY_WAIT_MS) await finish(deps, reviewer, action, { deploy: "unavailable" });
}

async function followUp(deps: SyncDeps, reviewer: SessionRecord): Promise<void> {
  const action = reviewer.review?.action;
  if (!action) return actOnReview(deps, reviewer);
  if (action.stage === "acting") {
    if (deps.now() - action.at <= ACT_STALE_MS) return;
    const reason = "wboard stopped while acting on the review; check the pull request";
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
