import type { GitHubAccess } from "@/backend/contract.ts";
import { parseTask } from "@/backend/managed-agents-map.ts";
import { GITHUB_TIMEOUT_MS } from "@/backend/review-policy/pull.ts";
import type { Fetch } from "@/github/client.ts";

/**
 * Writing to GitHub for a review (#158): merging a pull request the gate passed, and the credential a fixer session
 * pushes with. The cron has no person's token, so both need a credential the Worker holds; without one, wboard hands
 * the pull request to a person.
 */

/** GitHubWrite gives wboard a credential that can push to and merge a task's pull request, or none. */
export interface GitHubWrite {
  access(task: string): Promise<GitHubAccess | undefined>;
}

/** WriteEnv is the Worker's optional write credential for reviews. */
export interface WriteEnv {
  /**
   * GITHUB_WRITE_TOKEN can push to and merge the org's pull requests: Contents and Pull requests read and write. Unset,
   * wboard merges nothing and starts no fixer; a person takes over.
   */
  GITHUB_WRITE_TOKEN?: string;
}

/** writeFromEnv is the Worker's write credential, or undefined when none is set. */
export function writeFromEnv(env: WriteEnv): GitHubWrite | undefined {
  const token = env.GITHUB_WRITE_TOKEN?.trim();
  return token ? { access: async () => ({ token }) } : undefined;
}

/** MergeRequest is one merge: the task's pull request, pinned to the head commit the reviewer read. */
export interface MergeRequest {
  task: string;
  pull: number;
  /** sha is the head the merge must take; GitHub refuses the merge if the head moved. */
  sha: string;
}

/**
 * mergePull squash-merges a pull request at exactly the reviewed head and returns the merge commit. It throws when
 * GitHub refuses, as it does when the head moved, a branch rule blocks the merge, or the credential cannot merge.
 */
export async function mergePull(fetch: Fetch, access: GitHubAccess, merge: MergeRequest): Promise<string> {
  const ref = parseTask(merge.task);
  if (!ref) throw new Error(`not a task: ${merge.task}`);
  const url = `https://api.github.com/repos/${ref.owner}/${ref.repo}/pulls/${merge.pull}/merge`;
  const response = await fetch(url, {
    method: "PUT",
    headers: {
      accept: "application/vnd.github+json",
      authorization: `bearer ${access.token}`,
      "content-type": "application/json",
      "user-agent": "wboard",
    },
    body: JSON.stringify({ sha: merge.sha, merge_method: "squash" }),
    signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`GitHub refused the merge: HTTP ${response.status}`);
  const json = ((await response.json().catch(() => ({}))) ?? {}) as { merged?: unknown; sha?: unknown };
  if (json.merged !== true || typeof json.sha !== "string") throw new Error("GitHub did not merge the pull request");
  return json.sha;
}
