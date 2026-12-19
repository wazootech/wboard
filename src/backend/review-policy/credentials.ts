import type { GitHubAccess } from "@/backend/contract.ts";
import { parseTask } from "@/backend/managed-agents-map.ts";
import type { GitHubApp, Permissions } from "@/github/app-token.ts";

/**
 * The Worker's GitHub credentials for acting on a review (#158). The cron has no person's token, so it needs its own,
 * and it keeps two apart, each per org:
 *
 * - The merge App (#157) merges, with a token it mints for the pull request's repository alone; without it,
 *   `GITHUB_MERGE_TOKEN_<ORG>` merges. Only the Worker uses either; no session ever gets them.
 * - A fixer pushes with a token the wboard GitHub App mints for the task's repository alone (#183): an hour long, with
 *   no rule bypass. That App can never merge past the review rule.
 *
 * `<ORG>` is the org's login in upper case, with every character but a letter or a digit as `_`, so `wazootech` reads
 * `GITHUB_MERGE_TOKEN_WAZOOTECH`. Without the secret or the App, a person merges or fixes.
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

/** MERGE_SECRET starts the name of the per-org secret the Worker merges with. */
export const MERGE_SECRET = "GITHUB_MERGE_TOKEN";

/** FIX_PERMISSIONS are what a fixer's App token may do: push its branch and update its pull request. */
export const FIX_PERMISSIONS: Permissions = { contents: "write", pull_requests: "write" };

/**
 * MERGE_PERMISSIONS are what a merge App token may do: read the pull request's facts and CI, and merge it. The App's
 * bypass of the default branch's rules is set on the rule, not here.
 */
export const MERGE_PERMISSIONS: Permissions = {
  contents: "write",
  pull_requests: "write",
  checks: "read",
  statuses: "read",
};

/** orgSecret names an org's secret: the prefix, then the org's login in upper case with `_` for anything else. */
export const orgSecret = (prefix: string, org: string): string =>
  `${prefix}_${org.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`;

/** orgScoped is a credential that answers only for tasks in its own org, with what `mint` gives for the task. */
export function orgScoped(org: string, mint: (repo: string) => Promise<GitHubAccess>): GitHubWrite {
  const own = org.toLowerCase();
  return {
    org: own,
    access: async (task) => {
      const ref = parseTask(task);
      return ref?.owner === own ? mint(ref.repo) : undefined;
    },
  };
}

/** appFix is the fix credential from the App: a fresh token per fixer, for the task's repository only. */
export const appFix = (app: GitHubApp, org: string): GitHubWrite =>
  orgScoped(org, (repo) => app.token({ org, repo, permissions: FIX_PERMISSIONS, fresh: true }));

/** appMerge is the merge credential from the merge App: a token for the pull request's repository only. */
export const appMerge = (app: GitHubApp, org: string): GitHubWrite =>
  orgScoped(org, (repo) => app.token({ org, repo, permissions: MERGE_PERMISSIONS }));

/**
 * credentialsFor is one org's merge credential, from the merge App when there is one, else its merge secret, and its
 * fix credential from the App when there is one.
 */
export function credentialsFor(
  env: Readonly<Record<string, unknown>>,
  org: string,
  app?: GitHubApp,
  mergeApp?: GitHubApp,
): ReviewCredentials {
  const value = env[orgSecret(MERGE_SECRET, org)];
  const token = typeof value === "string" ? value.trim() : "";
  const merge = mergeApp ? appMerge(mergeApp, org) : token ? orgScoped(org, async () => ({ token })) : undefined;
  const fix = app ? appFix(app, org) : undefined;
  return { ...(merge && { merge }), ...(fix && { fix }) };
}
