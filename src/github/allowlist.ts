import { GITHUB_TIMEOUT_MS, GitHubStatusError, type GitHubRead } from "@/github/rest.ts";
import { isTransient } from "@/core/scm/transient.ts";
import type { Fetch } from "@/core/fetch.ts";
import { ConfigReadError, fetchBoardConfig } from "@/hosted/board-config.ts";
import { AllowlistUnavailable } from "@/backend/review-policy/allowlist.ts";

/** Reading an org's model allowlist from its `<org>/.github/wboard.yml` for a review (#150). */

/**
 * transientRead says whether a failed read of wboard.yml may pass. A 404 or another answer is final. A 403 is a rate
 * limit when GitHub says so, and always on an anonymous read, which shares an egress IP's limit.
 */
function transientRead(error: unknown, anonymous: boolean): boolean {
  if (!(error instanceof ConfigReadError)) return isTransient(error);
  if (error.status === 403) return anonymous || error.rateLimited;
  return isTransient(new GitHubStatusError(error.status, "wboard.yml"));
}

/**
 * orgAllowlist reads an org's model allowlist. An empty list allows every model, as for Start; it throws when unread,
 * as AllowlistUnavailable when trying again may work.
 */
export async function orgAllowlist(org: string, read: GitHubRead): Promise<readonly string[]> {
  const timed: Fetch = (url, init) => read.fetch(url, { ...init, signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS) });
  try {
    const config = await fetchBoardConfig(org, read.token, timed);
    return config.models?.allow ?? [];
  } catch (error) {
    if (!transientRead(error, !read.token)) throw error;
    throw new AllowlistUnavailable(error instanceof Error ? error.message : String(error), { cause: error });
  }
}
