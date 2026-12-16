import type { GitHubAccess } from "@/backend/contract.ts";
import { parseTask } from "@/backend/managed-agents-map.ts";

/**
 * The Worker's GitHub credentials for acting on a review (#158). The cron has no person's token, so it needs its own,
 * and it keeps two apart, each per org:
 *
 * - `GITHUB_MERGE_TOKEN_<ORG>` merges and reads. Only the Worker uses it; no session ever gets it.
 * - `GITHUB_FIX_TOKEN_<ORG>` is the one a fixer session pushes with: repository-scoped, with no rule bypass.
 *
 * `<ORG>` is the org's login in upper case, with every character but a letter or a digit as `_`, so `wazootech` reads
 * `GITHUB_MERGE_TOKEN_WAZOOTECH`. Without the secret, a person merges or fixes.
 */

/** GitHubWrite gives wboard a credential for one task, or none when the task is outside the credential's org. */
export interface GitHubWrite {
  /** org is the lower-case login of the org the credential belongs to. */
  org: string;
  access(task: string): Promise<GitHubAccess | undefined>;
}

/** ReviewCredentials are an org's two write credentials: one to merge, one for fixers to push. */
export interface ReviewCredentials {
  merge?: GitHubWrite;
  fix?: GitHubWrite;
}

/** MERGE_SECRET and FIX_SECRET start the names of the per-org secrets. */
export const MERGE_SECRET = "GITHUB_MERGE_TOKEN";
/** FIX_SECRET starts the name of the per-org secret a fixer pushes with. */
export const FIX_SECRET = "GITHUB_FIX_TOKEN";

/** orgSecret names an org's secret: the prefix, then the org's login in upper case with `_` for anything else. */
export const orgSecret = (prefix: string, org: string): string =>
  `${prefix}_${org.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`;

/** scoped is a credential that answers only for tasks in its own org. */
function scoped(org: string, token: string): GitHubWrite {
  const own = org.toLowerCase();
  return { org: own, access: async (task) => (parseTask(task)?.owner === own ? { token } : undefined) };
}

/** credentialsFor reads one org's merge and fix credentials from the Worker's secrets. Either may be absent. */
export function credentialsFor(env: Readonly<Record<string, unknown>>, org: string): ReviewCredentials {
  const read = (prefix: string) => {
    const value = env[orgSecret(prefix, org)];
    const token = typeof value === "string" ? value.trim() : "";
    return token ? scoped(org, token) : undefined;
  };
  const [merge, fix] = [read(MERGE_SECRET), read(FIX_SECRET)];
  return { ...(merge && { merge }), ...(fix && { fix }) };
}
