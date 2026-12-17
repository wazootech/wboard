import type { TaskRef } from "@/backend/managed-agents-map.ts";
import { type GitHubRead, githubGet } from "@/backend/review-policy/pull.ts";
import { type RequiredCheck, readRequired } from "@/backend/review-policy/required-checks.ts";

/**
 * How a commit's checks went (#158, #170): wboard reads them on a reviewed head before it acts, and on a merge commit to
 * check the deploy. It reads GitHub's check runs, commit statuses and check suites together, and on a head, the base
 * branch's required checks. Anything it cannot read in full is red, never green, and a check that has not been created
 * yet keeps the set from reading green.
 */

/**
 * CheckState is a commit's checks: all passed, some still running or missing, one failed or could not be read, or
 * unavailable: cancelled, or none at all, which is neither green nor a failure (checks_unavailable).
 */
export type CheckState = "green" | "pending" | "red" | "unavailable";

/** CHECKS_MAX is the most check runs, statuses or suites wboard reads on one commit; a commit with more is red. */
export const CHECKS_MAX = 100;

/** ACTIONS_APP_ID is GitHub Actions' App ID. Its queued suite is a workflow still starting, not an idle app. */
export const ACTIONS_APP_ID = 15368;

/** CheckRunJson is one check run: its name, the App that made it, and how it went. */
export interface CheckRunJson {
  name?: unknown;
  app?: { id?: unknown } | null;
  status?: unknown;
  conclusion?: unknown;
}

/** CheckRunsJson is the part of GitHub's check-runs answer wboard reads. */
export interface CheckRunsJson {
  total_count?: unknown;
  check_runs?: CheckRunJson[];
}

/** StatusJson is the part of GitHub's combined commit status wboard reads. */
export interface StatusJson {
  state?: unknown;
  total_count?: unknown;
  statuses?: { context?: unknown; state?: unknown }[];
}

/** SuitesJson is the part of GitHub's check-suites answer wboard reads. */
export interface SuitesJson {
  total_count?: unknown;
  check_suites?: { status?: unknown; app?: { id?: unknown } | null; latest_check_runs_count?: unknown }[];
}

/** CheckInput is everything checkState reads: runs, statuses, suites, and the base branch's required checks. */
export interface CheckInput {
  runs: CheckRunsJson;
  status: StatusJson;
  suites: SuitesJson;
  required: readonly RequiredCheck[];
}

const PASSED: readonly unknown[] = ["success", "neutral", "skipped"];
const CANCELLED: readonly unknown[] = ["cancelled", "stale"];
const JSON_TYPE = "application/vnd.github+json";
const whole = (count: unknown, list: unknown): list is unknown[] => Array.isArray(list) && count === list.length;

/** present is true when a run or status of the required check's name exists, from its App when it names one. */
function present(check: RequiredCheck, input: CheckInput): boolean {
  const runs = input.runs.check_runs ?? [];
  const fromApp = (run: CheckRunJson) => check.integrationId === undefined || run.app?.id === check.integrationId;
  if (runs.some((run) => run.name === check.context && fromApp(run))) return true;
  const statuses = input.status.statuses ?? [];
  return check.integrationId === undefined && statuses.some((status) => status.context === check.context);
}

/**
 * liveSuite is true for a suite still running: in progress, or queued with runs, from GitHub Actions, or from an App a
 * required check names. Other Apps leave a queued suite with no runs on every commit and never run, so it is ignored.
 */
function liveSuite(suite: NonNullable<SuitesJson["check_suites"]>[number], apps: readonly unknown[]): boolean {
  if (suite.status === "completed") return false;
  const runs = suite.latest_check_runs_count;
  return suite.status !== "queued" || runs !== 0 || apps.includes(suite.app?.id);
}

/**
 * checkState reads a commit's checks as one state. A list cut short or of the wrong shape, or any failure, is red.
 * Anything running, a live suite, or a required check not created yet is pending. Then a cancelled run, or no checks
 * at all, is unavailable. Only what is left is green.
 */
export function checkState(input: CheckInput): CheckState {
  const { runs, status, suites, required } = input;
  const statuses = status.statuses ?? (status.total_count === 0 ? [] : undefined);
  if (!whole(runs.total_count, runs.check_runs) || !whole(status.total_count, statuses)) return "red";
  if (!whole(suites.total_count, suites.check_suites)) return "red";
  const list = runs.check_runs ?? [];
  const states = (statuses as { state?: unknown }[]).map((s) => s.state);
  const failed = (run: CheckRunJson) => !PASSED.includes(run.conclusion) && !CANCELLED.includes(run.conclusion);
  if (list.some((run) => run.status === "completed" && failed(run))) return "red";
  if (states.some((state) => state !== "success" && state !== "pending")) return "red";
  const apps = [ACTIONS_APP_ID, ...required.map((check) => check.integrationId)];
  if (list.some((run) => run.status !== "completed") || states.includes("pending")) return "pending";
  if ((suites.check_suites ?? []).some((suite) => liveSuite(suite, apps))) return "pending";
  if (required.some((check) => !present(check, input))) return "pending";
  if (list.some((run) => CANCELLED.includes(run.conclusion))) return "unavailable";
  return list.length + states.length === 0 ? "unavailable" : "green";
}

const getJson = (read: GitHubRead, ref: TaskRef, path: string) =>
  githubGet(read, ref, path, JSON_TYPE).then((r) => r.json() as Promise<unknown>);

/**
 * readChecks reads the checks on one commit of a repository. With `branch`, the checks its rules require must all be
 * present and pass; a failure to read them throws, so unknown rules never read as green.
 */
export async function readChecks(read: GitHubRead, ref: TaskRef, sha: string, branch?: string): Promise<CheckState> {
  const [runs, status, suites, required] = await Promise.all([
    getJson(read, ref, `/commits/${sha}/check-runs?per_page=${CHECKS_MAX}`),
    getJson(read, ref, `/commits/${sha}/status?per_page=${CHECKS_MAX}`),
    getJson(read, ref, `/commits/${sha}/check-suites?per_page=${CHECKS_MAX}`),
    branch === undefined ? [] : readRequired(read, ref, branch),
  ]);
  const json = <T>(value: unknown) => (value ?? {}) as T;
  return checkState({ runs: json(runs), status: json(status), suites: json(suites), required });
}
