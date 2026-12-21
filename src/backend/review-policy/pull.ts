import { branchFor } from "@/backend/goal.ts";
import { parseTask, type TaskRef } from "@/backend/managed-agents-map.ts";
import { TransientError } from "@/core/scm/transient.ts";
import type { Fetch } from "@/github/client.ts";

/**
 * Which pull request a review is bound to (#140). wboard reviews only the writer's own pull request: open, in the
 * task's repository, from the writer's branch there, never a fork, into the default branch (#150), and pinned to the
 * head commit it read.
 */

/** GITHUB_TIMEOUT_MS bounds each GitHub request, so a slow GitHub cannot hold up the cron. */
export const GITHUB_TIMEOUT_MS = 10_000;

/** GitHubRead is how wboard reads GitHub for a review: GET only, with a read-only token or none. */
export interface GitHubRead {
  fetch: Fetch;
  token?: string;
}

/** PullHead is the pull request a review is bound to: the base and head commits the diff runs between. */
export interface PullHead {
  baseSha: string;
  /** baseRef is the branch the pull request merges into, whose rules say which checks it needs (#170). */
  baseRef: string;
  headSha: string;
  /**
   * mergeable is true only when GitHub says it can merge now: no conflicts, and no branch rule blocks it (#158). It is
   * undefined while GitHub is still working it out.
   */
  mergeable?: boolean;
  /** changedFiles is how many files GitHub says the pull request changes, when it says. */
  changedFiles?: number;
}

/** MERGEABLE_STATES are GitHub's `mergeable_state` values under which wboard may merge. */
const MERGEABLE_STATES: readonly unknown[] = ["clean", "has_hooks", "unstable"];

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

/** reviewKey is a review's intent key, the same for every spelling of one pull request's link. */
export function reviewKey(task: string, pullRequest: string, round: number): string {
  return `review|${pullKey(task, pullRequest)}|${round}`;
}

/** againKey is the intent key of the one restart of a review its host never took, so a second is never started (#374). */
export function againKey(task: string, pullRequest: string, round: number): string {
  return `${reviewKey(task, pullRequest, round)}|again`;
}

/** GitHubError is an answer from GitHub other than 2xx, with its HTTP status and, for a 403, the start of its body. */
export class GitHubError extends Error {
  constructor(
    readonly status: number,
    path: string,
    readonly detail = "",
  ) {
    super(`GitHub returned HTTP ${status} for ${path}`);
  }
}

/**
 * isTransient is true for a GitHub failure worth retrying: a rate limit (403, 429), a server error, a timeout, or a
 * network error. Anything else is an answer, and retrying would only repeat it.
 */
export function isTransient(error: unknown): boolean {
  if (error instanceof TransientError) return true;
  if (error instanceof GitHubError) return error.status === 403 || error.status === 429 || error.status >= 500;
  const name = typeof error === "object" && error !== null ? (error as { name?: unknown }).name : undefined;
  const timedOut = error instanceof Error && /timed out|timeout/i.test(error.message);
  return error instanceof TypeError || name === "TimeoutError" || name === "AbortError" || timedOut;
}

/** githubGet makes one GET request to a repository's API, and throws on any answer but 2xx. */
export async function githubGet(read: GitHubRead, ref: TaskRef, path: string, accept: string): Promise<Response> {
  const headers: Record<string, string> = { accept, "user-agent": "wboard" };
  if (read.token) headers.authorization = `bearer ${read.token}`;
  const url = `https://api.github.com/repos/${ref.owner}/${ref.repo}${path}`;
  const response = await read.fetch(url, { method: "GET", headers, signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS) });
  if (!response.ok) {
    // A 403 says why in its body: a rate limit, or a plan that lacks a feature (#170).
    const detail = response.status === 403 ? (await response.text().catch(() => "")).slice(0, 300) : "";
    throw new GitHubError(response.status, path, detail);
  }
  return response;
}

interface PullJson {
  state?: unknown;
  mergeable?: unknown;
  mergeable_state?: unknown;
  changed_files?: unknown;
  base?: { sha?: unknown; ref?: unknown; repo?: { full_name?: unknown; default_branch?: unknown } | null };
  head?: { sha?: unknown; ref?: unknown; repo?: { full_name?: unknown } | null };
}

const lower = (value: unknown) => (typeof value === "string" ? value.toLowerCase() : undefined);

/**
 * readPull reads a pull request and checks it is the writer's own, still open, and aimed at the repository's default
 * branch, or throws why it is not.
 */
export async function readPull(read: GitHubRead, ref: TaskRef, task: string, pull: number): Promise<PullHead> {
  const json = (await (await githubGet(read, ref, `/pulls/${pull}`, "application/vnd.github+json")).json()) as PullJson;
  const repo = `${ref.owner}/${ref.repo}`;
  if (json.state !== "open") throw new Error("the pull request is not open");
  if (lower(json.base?.repo?.full_name) !== repo)
    throw new Error("the pull request does not target the work item's repository");
  const defaultBranch = json.base?.repo?.default_branch;
  if (typeof defaultBranch !== "string" || defaultBranch === "" || json.base?.ref !== defaultBranch)
    throw new Error("the pull request does not target the default branch");
  if (lower(json.head?.repo?.full_name) !== repo) throw new Error("the pull request comes from a fork");
  if (json.head?.ref !== branchFor(task)) throw new Error(`the pull request is not from ${branchFor(task)}`);
  const [baseSha, headSha] = [json.base?.sha, json.head?.sha];
  if (typeof baseSha !== "string" || typeof headSha !== "string") throw new Error("the pull request has no commits");
  const unknown = json.mergeable === null || json.mergeable === undefined || json.mergeable_state === "unknown";
  const mergeable = json.mergeable === true && MERGEABLE_STATES.includes(json.mergeable_state);
  const changedFiles = typeof json.changed_files === "number" ? json.changed_files : undefined;
  return {
    baseSha,
    baseRef: defaultBranch,
    headSha,
    ...(!unknown && { mergeable }),
    ...(changedFiles !== undefined && { changedFiles }),
  };
}
