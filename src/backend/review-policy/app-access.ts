import { AllowlistUnavailable, orgAllowlist } from "@/backend/review-policy/allowlist.ts";
import { type GitHubRead, isTransient } from "@/backend/review-policy/pull.ts";
import type { ReviewSettings } from "@/backend/review-policy/reviewer.ts";
import { GitHubApp, type Permissions } from "@/github/app-token.ts";
import type { Fetch } from "@/github/client.ts";

/**
 * Reading GitHub for a review as the wboard GitHub App (#183). With `GITHUB_APP_ID` and `GITHUB_APP_PRIVATE_KEY` set,
 * each read gets an installation token for one repository with read permissions only. Without them, wboard reads with
 * `GITHUB_REVIEW_TOKEN`, or anonymously, as before.
 */

/**
 * AppEnv is the Worker's App settings: each App's ID, a var, and its private key as PEM, a secret. The merge App (#157)
 * is a second App, allowed to merge past the default branch's rules, that only the Worker's merge step uses.
 */
export interface AppEnv {
  GITHUB_APP_ID?: string;
  GITHUB_APP_PRIVATE_KEY?: string;
  GITHUB_MERGE_APP_ID?: string;
  GITHUB_MERGE_APP_PRIVATE_KEY?: string;
}

/** CONFIG_PERMISSIONS read the org's `.github/wboard.yml`. */
export const CONFIG_PERMISSIONS: Permissions = { contents: "read" };

/** REVIEW_PERMISSIONS read a pull request, its issue, its diff, and its checks and statuses. */
export const REVIEW_PERMISSIONS: Permissions = {
  contents: "read",
  pull_requests: "read",
  issues: "read",
  checks: "read",
  statuses: "read",
};

const appWith = (id: string | undefined, key: string | undefined, fetcher: Fetch): GitHubApp | undefined => {
  const appId = id?.trim();
  const privateKey = key?.trim();
  return appId && privateKey ? new GitHubApp({ appId, privateKey, fetch: fetcher }) : undefined;
};

/** appFrom is the Worker's App, or undefined unless both its ID and its key are set. */
export const appFrom = (env: AppEnv, fetcher: Fetch): GitHubApp | undefined =>
  appWith(env.GITHUB_APP_ID, env.GITHUB_APP_PRIVATE_KEY, fetcher);

/** mergeAppFrom is the Worker's merge App (#157), or undefined unless both its ID and its key are set. */
export const mergeAppFrom = (env: AppEnv, fetcher: Fetch): GitHubApp | undefined =>
  appWith(env.GITHUB_MERGE_APP_ID, env.GITHUB_MERGE_APP_PRIVATE_KEY, fetcher);

/** appReadToken reads one of an org's repositories with an App token that may only read what a review needs. */
export const appReadToken =
  (app: GitHubApp, org: string) =>
  async (repo: string): Promise<string> =>
    (await app.token({ org, repo, permissions: REVIEW_PERMISSIONS })).token;

/**
 * appAllowlist reads an org's model allowlist with an App token for its `.github` repository. A transient failure to
 * mint one is AllowlistUnavailable, so the review is tried again, as for a failed read.
 */
export async function appAllowlist(app: GitHubApp, org: string, fetcher: Fetch): Promise<readonly string[]> {
  let token: string;
  try {
    token = (await app.token({ org, repo: ".github", permissions: CONFIG_PERMISSIONS })).token;
  } catch (error) {
    if (!isTransient(error)) throw error;
    throw new AllowlistUnavailable(error instanceof Error ? error.message : String(error), { cause: error });
  }
  return orgAllowlist(org, { fetch: fetcher, token });
}

/**
 * readerFor is how a review reads one of the org's repositories: with an App token when the App is set, else with
 * `fallback`, else with the read-only token, else anonymously.
 */
export async function readerFor(settings: ReviewSettings, repo: string, fallback?: string): Promise<GitHubRead> {
  if (settings.readToken) return { fetch: settings.fetch, token: await settings.readToken(repo) };
  const token = fallback ?? settings.token;
  return { fetch: settings.fetch, ...(token && { token }) };
}
