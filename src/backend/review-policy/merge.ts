import type { GitHubAccess } from "@/backend/contract.ts";
import { parseTask } from "@/backend/managed-agents-map.ts";
import { GITHUB_TIMEOUT_MS } from "@/backend/review-policy/pull.ts";
import type { Fetch } from "@/github/client.ts";

/**
 * Merging a pull request the gate passed (#158), with the Worker's merge credential, pinned to the reviewed head. A
 * merge whose answer is lost, as on a timeout, is checked by reading the pull request again before wboard concludes.
 */

/** MergeRequest is one merge: the task's pull request, pinned to the head commit the reviewer read. */
export interface MergeRequest {
  task: string;
  pull: number;
  /** sha is the head the merge must take; GitHub refuses the merge if the head moved. */
  sha: string;
}

/** MergeRefused is GitHub's answer refusing a merge, which wboard never second-guesses. */
export class MergeRefused extends Error {}

const headersFor = (access: GitHubAccess): Record<string, string> => ({
  accept: "application/vnd.github+json",
  authorization: `bearer ${access.token}`,
  "content-type": "application/json",
  "user-agent": "wboard",
});

interface MergeAnswer {
  merged?: unknown;
  sha?: unknown;
  merge_commit_sha?: unknown;
  head?: { sha?: unknown } | null;
}

/** mergedAt reads the pull request again: its merge commit if it merged at `sha`, or undefined. */
async function mergedAt(fetch: Fetch, access: GitHubAccess, url: string, sha: string): Promise<string | undefined> {
  const headers = headersFor(access);
  const response = await fetch(url, { method: "GET", headers, signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS) });
  if (!response.ok) return undefined;
  const json = (await response.json()) as MergeAnswer;
  const merged = json.merged === true && json.head?.sha === sha && typeof json.merge_commit_sha === "string";
  return merged ? (json.merge_commit_sha as string) : undefined;
}

/**
 * mergePull squash-merges a pull request at exactly the reviewed head and returns the merge commit. It throws
 * MergeRefused when GitHub refuses, as it does when the head moved, a branch rule blocks the merge, or the credential
 * cannot merge. When the answer is lost or unreadable, it reads the pull request again, and throws only if it did not
 * merge at that head.
 */
export async function mergePull(fetch: Fetch, access: GitHubAccess, merge: MergeRequest): Promise<string> {
  const ref = parseTask(merge.task);
  if (!ref) throw new Error(`not a task: ${merge.task}`);
  const pullUrl = `https://api.github.com/repos/${ref.owner}/${ref.repo}/pulls/${merge.pull}`;
  let answer: MergeAnswer | undefined;
  try {
    const response = await fetch(`${pullUrl}/merge`, {
      method: "PUT",
      headers: headersFor(access),
      body: JSON.stringify({ sha: merge.sha, merge_method: "squash" }),
      signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
    });
    if (!response.ok && response.status < 500)
      throw new MergeRefused(`GitHub refused the merge: HTTP ${response.status}`);
    if (response.ok) answer = (await response.json()) as MergeAnswer;
  } catch (error) {
    if (error instanceof MergeRefused) throw error;
  }
  if (answer?.merged === true && typeof answer.sha === "string") return answer.sha;
  const sha = await mergedAt(fetch, access, pullUrl, merge.sha).catch(() => undefined);
  if (sha) return sha;
  throw new Error("GitHub did not confirm the merge");
}
