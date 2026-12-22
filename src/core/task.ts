/** PullState is where a pull request stands on GitHub. */
export type PullState = "open" | "closed" | "merged";

/** Checks is the combined result of a pull request's latest commit checks. */
export type Checks = "success" | "failure" | "pending";

/** Review is a pull request's review decision. */
export type Review = "approved" | "changes" | "required";

/** Pull is the part of a pull request that decides a task's column. */
export interface Pull {
  number: number;
  url: string;
  state: PullState;
  draft: boolean;
  /** head is the pull request's head commit, a full SHA, when GitHub gave it. */
  head?: string;
  checks?: Checks;
  review?: Review;
  /** Logins, and teams as "org/slug", asked to review it, lower case. */
  reviewers?: string[];
}

/** Task is one GitHub issue or pull request on the board. */
export interface Task {
  /** Lower-case `owner/repo#123`, the key presence records use. */
  id: string;
  kind: "issue" | "pr";
  repo: string;
  number: number;
  title: string;
  url: string;
  /** Issue state, or the pull request's own state for a `pr` task. */
  state: PullState;
  assignees: string[];
  /** GitHub's numeric account IDs, in step with `assignees` where GitHub gave one; absent when it gave none. */
  assigneeIds?: (string | undefined)[];
  /** GitHub's numeric repository ID, as a string, when it was read. */
  repoId?: string;
  labels: string[];
  /** The project Priority field, or a `P0`-style label when the task is not on a project. */
  priority?: string;
  /** The project Status field, when the task came from a project. */
  status?: string;
  updatedAt: string;
  /** For an issue, the open pull request that closes it, else the newest one; for a pull request, itself. */
  pull?: Pull;
  /** Claude Code session links from the linked pull requests' `Claude-Session` commit trailers, oldest first. */
  sessions?: string[];
}

/** taskId is the presence key for a task: `owner/repo#number`, lower case. */
export function taskId(repo: string, number: number): string {
  return `${repo.toLowerCase()}#${number}`;
}

const TASK_ID = /^([a-z0-9][a-z0-9-]*)\/([a-z0-9._-]+)#([1-9][0-9]{0,9})$/;

/**
 * sameTask says whether two work items are one (#250). With the repository known on both sides, that and the number
 * decide, whatever the names say. With either unknown, only the very same name does.
 */
export function sameTask(a: string, repoA: string | undefined, b: string, repoB: string | undefined): boolean {
  if (repoA === undefined || repoB === undefined) return a === b;
  return repoA === repoB && a.split("#")[1] === b.split("#")[1];
}

/** branchFor names the branch a session pushes for a task, such as `wboard-123`. */
export const branchFor = (task: string): string => `wboard-${task.split("#")[1]}`;

/** parseTaskId checks a task id against a strict pattern and returns it normalized, or undefined. */
export function parseTaskId(text: string): { id: string; owner: string; repo: string; number: number } | undefined {
  const match = TASK_ID.exec(text.trim().toLowerCase());
  if (!match) return undefined;
  const [id, owner = "", repo = "", number = "0"] = match;
  return { id, owner, repo, number: Number(number) };
}
