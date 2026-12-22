import { branchFor } from "@/backend/goal.ts";
import { parseTask, type TaskRef } from "@/backend/managed-agents-map.ts";
import { ProviderAnswerError } from "@/core/scm/transient.ts";
import type { Fetch } from "@/core/fetch.ts";

/**
 * Which pull request a review is bound to (#140). wboard reviews only the writer's own pull request: open, in the
 * task's repository, from the writer's branch there, never a fork, into the default branch (#150), and pinned to the
 * head commit it read.
 */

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
