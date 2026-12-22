import { parseTask } from "@/backend/managed-agents-map.ts";

/** How wboard names the pull request a review is bound to (#140), from its link and the work item's ID. */

const PULL = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)$/;

/** pullIn returns a pull request's number when its link is in the task's own repository, and undefined otherwise. */
export function pullIn(task: string, pullRequest: string): number | undefined {
  const ref = parseTask(task);
  const match = PULL.exec(pullRequest);
  if (!ref || !match) return undefined;
  const same = match[1]?.toLowerCase() === ref.owner && match[2]?.toLowerCase() === ref.repo;
  return same ? Number(match[3]) : undefined;
}

/** pullKey names a pull request the same way for every spelling of its link. */
export function pullKey(task: string, pullRequest: string): string {
  const pull = pullIn(task, pullRequest);
  return pull === undefined ? pullRequest.toLowerCase() : `${task.split("#")[0]}/pull/${pull}`;
}

/**
 * samePull says whether a run of the work item reviewed `pullRequest`, under any spelling of its link. A run stored
 * under another name of the repository counts by number, in its own repository's link (#250): it only adds to what
 * holds a review or an override back.
 */
export function samePull(task: string, pullRequest: string, run: { task: string; review?: { pullRequest: string } }) {
  if (!run.review) return false;
  if (pullKey(task, run.review.pullRequest) === pullKey(task, pullRequest)) return true;
  const number = pullIn(task, pullRequest);
  return number !== undefined && pullIn(run.task, run.review.pullRequest) === number;
}

/** reviewKey is a review's intent key, the same for every spelling of one pull request's link. */
export function reviewKey(task: string, pullRequest: string, round: number): string {
  return `review|${pullKey(task, pullRequest)}|${round}`;
}

/** againKey is the intent key of the one restart of a review its host never took, so a second is never started (#374). */
export function againKey(task: string, pullRequest: string, round: number): string {
  return `${reviewKey(task, pullRequest, round)}|again`;
}
