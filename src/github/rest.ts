import type { TaskRef } from "@/backend/managed-agents-map.ts";
import type { Fetch } from "@/core/fetch.ts";
import type { RepoDirectory } from "@/core/scm/directory.ts";
import type { RepoRef } from "@/core/scm/types.ts";
import { ProviderAnswerError, Said } from "@/core/scm/transient.ts";

/** How wboard reads GitHub's REST API for a review: GET only, each request bounded in time. */

/** GITHUB_TIMEOUT_MS bounds each GitHub request, so a slow GitHub cannot hold up the cron. */
export const GITHUB_TIMEOUT_MS = 10_000;

/** GitHubRead is how wboard reads GitHub for a review: GET only, with a read-only token or none. */
export interface GitHubRead {
  fetch: Fetch;
  token?: string;
}

/** GitHubStatusError is an answer from GitHub other than 2xx, with its HTTP status and, for a 403, the start of its body. */
export class GitHubStatusError extends ProviderAnswerError {
  constructor(
    readonly status: number,
    path: string,
    readonly detail = "",
  ) {
    // A rate limit (403, 429) or a server error may pass.
    super(`GitHub returned HTTP ${status} for ${path}`, status === 403 || status === 429 || status >= 500);
  }
}

/** refIn names a repository for githubGet from the directory that resolved it, and throws for any other. */
export function refIn(directory: RepoDirectory, repo: RepoRef): TaskRef {
  const [owner, name] = (directory.locatorOf(repo) ?? "").split("/");
  if (!owner || !name) throw new Said("the repository is not known to this directory");
  return { owner, repo: name, number: 0 };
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
    throw new GitHubStatusError(response.status, path, detail);
  }
  return response;
}
