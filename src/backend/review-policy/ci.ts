import type { TaskRef } from "@/backend/managed-agents-map.ts";
import { type GitHubRead, githubGet } from "@/backend/review-policy/pull.ts";

/**
 * How a commit's checks went (#158): wboard reads them on a reviewed head before it acts, and on a merge commit to
 * check the deploy. It reads GitHub's check runs and commit statuses together, and anything it cannot read in full is
 * red, never green.
 */

/** CheckState is a commit's checks: all passed, some still running, or one failed or could not be read. */
export type CheckState = "green" | "pending" | "red";

/** CHECKS_MAX is the most check runs wboard reads on one commit; a commit with more is red. */
export const CHECKS_MAX = 100;

/** CheckRunsJson is the part of GitHub's check-runs answer wboard reads. */
export interface CheckRunsJson {
  total_count?: unknown;
  check_runs?: { status?: unknown; conclusion?: unknown }[];
}

/** StatusJson is the part of GitHub's combined commit status wboard reads. */
export interface StatusJson {
  state?: unknown;
  total_count?: unknown;
}

const PASSED: readonly unknown[] = ["success", "neutral", "skipped"];
const JSON_TYPE = "application/vnd.github+json";

/**
 * checkState reads check runs and statuses as one state. A commit with no checks at all is pending, since its CI may
 * not have started; a list cut short or of the wrong shape is red.
 */
export function checkState(runs: CheckRunsJson, status: StatusJson): CheckState {
  const list = Array.isArray(runs.check_runs) ? runs.check_runs : undefined;
  const statuses = status.total_count;
  if (!list || runs.total_count !== list.length || typeof statuses !== "number") return "red";
  if (list.length + statuses === 0) return "pending";
  if (list.some((run) => run.status === "completed" && !PASSED.includes(run.conclusion))) return "red";
  if (statuses > 0 && status.state !== "success" && status.state !== "pending") return "red";
  if (list.some((run) => run.status !== "completed") || (statuses > 0 && status.state !== "success")) return "pending";
  return "green";
}

/** readChecks reads the checks on one commit of a repository. */
export async function readChecks(read: GitHubRead, ref: TaskRef, sha: string): Promise<CheckState> {
  const [runs, status] = await Promise.all([
    githubGet(read, ref, `/commits/${sha}/check-runs?per_page=${CHECKS_MAX}`, JSON_TYPE).then((r) => r.json()),
    githubGet(read, ref, `/commits/${sha}/status`, JSON_TYPE).then((r) => r.json()),
  ]);
  return checkState((runs ?? {}) as CheckRunsJson, (status ?? {}) as StatusJson);
}
