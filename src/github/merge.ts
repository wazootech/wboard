import type { Fetch } from "@/core/fetch.ts";
import { UNCONFIRMED_MERGE } from "@/core/log/override.ts";
import type { RepoDirectory } from "@/core/scm/directory.ts";
import type { SourceWriter, WriteResult } from "@/core/scm/provider.ts";
import type { RevisionRef } from "@/core/scm/types.ts";
import { GITHUB_TIMEOUT_MS } from "@/github/rest.ts";

/**
 * Merging a pull request the gate passed (#158), with the Worker's merge credential, pinned to the head the gate checked. A
 * merge whose answer is lost, as on a timeout, is checked by reading the pull request again before wboard concludes.
 */

/** MergeDeps are what GitHub merging needs: the org's merge secret, the transport, and the way back to `owner/repo`. */
export interface MergeDeps {
  /** org is the lower-case login the merge credential belongs to; another org's repository is `not_granted`. */
  org: string;
  /** token is the org's merge secret; without it every merge is `not_granted`. */
  token?: string;
  directory: RepoDirectory;
  fetch: Fetch;
}

interface MergeAnswer {
  merged?: unknown;
  sha?: unknown;
  merge_commit_sha?: unknown;
  head?: { sha?: unknown } | null;
}

/** MERGER is the account a merge reports, since the merge credential is a secret with no account behind it. */
const MERGER = { account: "", handle: "wboard-merge" };

/** mergedAt reads the pull request again: its merge commit if it merged at `sha`, or undefined. */
async function mergedAt(deps: MergeDeps, headers: Record<string, string>, url: string, sha: string) {
  const response = await deps.fetch(url, { method: "GET", headers, signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS) });
  if (!response.ok) return undefined;
  const json = (await response.json()) as MergeAnswer;
  const merged = json.merged === true && json.head?.sha === sha && typeof json.merge_commit_sha === "string";
  return merged ? (json.merge_commit_sha as string) : undefined;
}

/** put sends the merge, returning GitHub's answer, a refusal text for a 4xx, or undefined when the answer was lost. */
async function put(deps: MergeDeps, headers: Record<string, string>, url: string, sha: string) {
  try {
    const response = await deps.fetch(`${url}/merge`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ sha, merge_method: "squash" }),
      signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
    });
    if (!response.ok && response.status < 500) return `GitHub refused the merge: HTTP ${response.status}`;
    return response.ok ? ((await response.json()) as MergeAnswer) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * githubMerge squash-merges a pull request at exactly the head the caller names. GitHub's refusal (a moved head, a branch
 * rule, a credential that cannot merge) is `refused`; no secret or another org's repository is `not_granted`; an
 * answer that is lost and cannot be confirmed by reading the pull request again is `unavailable`.
 */
export function githubMerge(deps: MergeDeps): SourceWriter["merge"] {
  return async (request): Promise<WriteResult<RevisionRef>> => {
    const locator = deps.directory.locatorOf(request.change.repo);
    if (!deps.token || !locator || locator.split("/")[0] !== deps.org.toLowerCase()) {
      return { ok: false, refusal: "not_granted", detail: "wboard has no merge credential for this repository" };
    }
    const headers = {
      accept: "application/vnd.github+json",
      authorization: `bearer ${deps.token}`,
      "content-type": "application/json",
      "user-agent": "wboard",
    };
    const url = `https://api.github.com/repos/${locator}/pulls/${request.change.id}`;
    const answer = await put(deps, headers, url, request.expect.id);
    if (typeof answer === "string") return { ok: false, refusal: "refused", detail: answer };
    const done = (id: string): WriteResult<RevisionRef> => ({
      ok: true,
      value: { repo: request.change.repo, id },
      as: MERGER,
    });
    if (answer?.merged === true && typeof answer.sha === "string") return done(answer.sha);
    const sha = await mergedAt(deps, headers, url, request.expect.id).catch(() => undefined);
    if (sha) return done(sha);
    return { ok: false, refusal: "unavailable", detail: UNCONFIRMED_MERGE };
  };
}
