import { branchFor } from "@/backend/goal.ts";
import type { TaskRef } from "@/backend/managed-agents-map.ts";
import type { MergedPull } from "@/core/log/override.ts";
import { type GitHubRead, githubGet } from "@/github/rest.ts";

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
  /** merged is set when the pull request is merged, and only for a caller that asked to read merged ones. */
  merged?: MergedPull;
}

/** MERGEABLE_STATES are GitHub's `mergeable_state` values under which wboard may merge. */
const MERGEABLE_STATES: readonly unknown[] = ["clean", "has_hooks", "unstable"];

interface PullJson {
  state?: unknown;
  mergeable?: unknown;
  mergeable_state?: unknown;
  changed_files?: unknown;
  merged?: unknown;
  merge_commit_sha?: unknown;
  merged_by?: { id?: unknown } | null;
  base?: { sha?: unknown; ref?: unknown; repo?: { full_name?: unknown; default_branch?: unknown } | null };
  head?: { sha?: unknown; ref?: unknown; repo?: { full_name?: unknown } | null };
}

const lower = (value: unknown) => (typeof value === "string" ? value.toLowerCase() : undefined);

/** mergeOf is a merged pull request's merge commit and merging account. */
function mergeOf({ merge_commit_sha: sha, merged_by: by }: PullJson): MergedPull {
  if (typeof sha !== "string") throw new Error("GitHub named no merge commit");
  return { sha, ...(typeof by?.id === "number" && { byId: by.id }) };
}

/**
 * readPull reads a pull request and checks it is the writer's own, still open, and aimed at the repository's default
 * branch, or throws why it is not. With `mergedToo`, one GitHub says is merged passes as well; a closed one never does.
 */
export async function readPull(
  read: GitHubRead,
  ref: TaskRef,
  task: string,
  pull: number,
  mergedToo = false,
): Promise<PullHead> {
  const json = (await (await githubGet(read, ref, `/pulls/${pull}`, "application/vnd.github+json")).json()) as PullJson;
  const repo = `${ref.owner}/${ref.repo}`;
  const merged = mergedToo && json.merged === true ? mergeOf(json) : undefined;
  if (!merged && json.state !== "open") throw new Error("the pull request is not open");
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
    ...(merged && { merged }),
  };
}
