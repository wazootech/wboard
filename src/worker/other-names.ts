import { pullIn, samePull } from "@/backend/review-policy/pull.ts";
import type { RunRecord } from "@/core/run.ts";
import { statusOutcome } from "@/core/verdict/status-outcome.ts";
import type { Internal } from "@/worker/internal.ts";

/**
 * objectionElsewhere says whether a review under another name of the repository objected to the pull request since
 * `reviewer` started (#250). It only ever objects: a pass found under another name counts for nothing.
 */
export async function objectionElsewhere(internal: Internal, reviewer: RunRecord): Promise<boolean> {
  const { pullRequest, writer } = reviewer.review!;
  const number = pullIn(reviewer.task, pullRequest);
  const runs = await internal.forTask(reviewer.task, writer);
  const others = runs.filter((run) => run.task !== reviewer.task);
  const said = others.some(
    (run) =>
      run.review?.verdict !== undefined &&
      run.review.verdict !== "merge" &&
      (run.endedAt ?? run.startedAt) >= reviewer.startedAt &&
      samePull(reviewer.task, pullRequest, run),
  );
  if (said) return true;
  for (const task of new Set(others.map((run) => run.task))) {
    const all = (await internal.verdicts?.(task)) ?? [];
    const replaced = new Set(all.map((verdict) => verdict.supersedes));
    const objects = all.some(
      (verdict) =>
        verdict.pullRequest === `${task.split("#")[0]}#${number}` &&
        !replaced.has(verdict.id) &&
        verdict.recordedAt >= reviewer.startedAt &&
        statusOutcome(verdict).verdict !== "merge",
    );
    if (objects) return true;
  }
  return false;
}
