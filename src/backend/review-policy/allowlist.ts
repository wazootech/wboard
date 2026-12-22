import { GITHUB_TIMEOUT_MS, GitHubError, type GitHubRead } from "@/backend/review-policy/pull.ts";
import { isTransient } from "@/core/scm/transient.ts";
import type { Fetch } from "@/github/client.ts";
import { ConfigReadError, fetchBoardConfig } from "@/hosted/board-config.ts";

/**
 * Which models may review (#150). A reviewer runs only on a model the org allows, read from the same
 * `<org>/.github/wboard.yml` that cloud Start reads, so review never spends on a model Start would refuse.
 */

/** AllowlistUnavailable is a read of the allowlist that failed for a reason that may pass: a retry may succeed. */
export class AllowlistUnavailable extends Error {}

/**
 * transientRead says whether a failed read of wboard.yml may pass. A 404 or another answer is final. A 403 is a rate
 * limit when GitHub says so, and always on an anonymous read, which shares an egress IP's limit.
 */
function transientRead(error: unknown, anonymous: boolean): boolean {
  if (!(error instanceof ConfigReadError)) return isTransient(error);
  if (error.status === 403) return anonymous || error.rateLimited;
  return isTransient(new GitHubError(error.status, "wboard.yml"));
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

/** AllowlistCheck is whether a model may run: it may, it may not (with why), or the allowlist could not be read yet. */
export type AllowlistCheck = { kind: "allowed" } | { kind: "refused" | "retry"; reason: string };

/**
 * checkAllowlist says whether a reviewer model may run on the org's allowlist. IDs match trimmed and in any case. A
 * transient read failure is "retry", not a refusal.
 */
export async function checkAllowlist(
  model: string,
  allowedModels: () => Promise<readonly string[]>,
): Promise<AllowlistCheck> {
  let allow: readonly string[];
  try {
    allow = await allowedModels();
  } catch (error) {
    const reason = `could not read the org's model allowlist: ${error instanceof Error ? error.message : String(error)}`;
    return { kind: error instanceof AllowlistUnavailable ? "retry" : "refused", reason };
  }
  if (!Array.isArray(allow)) return { kind: "refused", reason: "the org's model allowlist is not a list" };
  const tidy = (id: unknown) => (typeof id === "string" ? id.trim().toLowerCase() : undefined);
  const allowed = allow.length === 0 || allow.some((id) => tidy(id) === tidy(model));
  return allowed ? { kind: "allowed" } : { kind: "refused", reason: `${model} is not in the org's model allowlist` };
}

/** modelRefusal says why a reviewer model may not run, or undefined when the org's allowlist allows it. */
export async function modelRefusal(
  model: string,
  allowedModels: () => Promise<readonly string[]>,
): Promise<string | undefined> {
  const check = await checkAllowlist(model, allowedModels);
  return check.kind === "allowed" ? undefined : check.reason;
}
