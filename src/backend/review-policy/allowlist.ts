import { GITHUB_TIMEOUT_MS, type GitHubRead } from "@/backend/review-policy/pull.ts";
import type { Fetch } from "@/github/client.ts";
import { fetchBoardConfig } from "@/hosted/board-config.ts";

/**
 * Which models may review (#150). A reviewer runs only on a model the org allows, read from the same
 * `<org>/.github/wboard.yml` that cloud Start reads, so review never spends on a model Start would refuse.
 */

/** orgAllowlist reads an org's model allowlist. An empty list allows every model, as for Start; it throws when unread. */
export async function orgAllowlist(org: string, read: GitHubRead): Promise<readonly string[]> {
  const timed: Fetch = (url, init) => read.fetch(url, { ...init, signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS) });
  const config = await fetchBoardConfig(org, read.token, timed);
  return config.models?.allow ?? [];
}

/**
 * modelRefusal says why a reviewer model may not run, or undefined when the org's allowlist allows it. IDs match
 * trimmed and in any case.
 */
export async function modelRefusal(
  model: string,
  allowedModels: () => Promise<readonly string[]>,
): Promise<string | undefined> {
  let allow: readonly string[];
  try {
    allow = await allowedModels();
  } catch (error) {
    return `could not read the org's model allowlist: ${error instanceof Error ? error.message : String(error)}`;
  }
  if (!Array.isArray(allow)) return "the org's model allowlist is not a list";
  const tidy = (id: unknown) => (typeof id === "string" ? id.trim().toLowerCase() : undefined);
  const allowed = allow.length === 0 || allow.some((id) => tidy(id) === tidy(model));
  return allowed ? undefined : `${model} is not in the org's model allowlist`;
}
