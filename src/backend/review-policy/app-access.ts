import { AllowlistUnavailable, orgAllowlist } from "@/backend/review-policy/allowlist.ts";
import type { GitHubRead } from "@/backend/review-policy/pull.ts";
import { isTransient } from "@/core/scm/transient.ts";
import type { ReviewSettings } from "@/backend/review-policy/reviewer.ts";
import { GitHubApp, type Permissions } from "@/github/app-token.ts";
import type { Fetch } from "@/github/client.ts";

/**
 * Reading GitHub for a review as the wboard GitHub App (#183). With `GITHUB_APP_ID` and `GITHUB_APP_PRIVATE_KEY` set,
 * each read gets an installation token for one repository with read permissions only. Without them, wboard reads with
 * `GITHUB_REVIEW_TOKEN`, or anonymously, as before.
 */

/** AppEnv is the Worker's App settings: the App ID, a var, and its private key as PEM, a secret. */
export interface AppEnv {
  GITHUB_APP_ID?: string;
  GITHUB_APP_PRIVATE_KEY?: string;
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

/** appFrom is the Worker's App, or undefined unless both its ID and its key are set. */
export function appFrom(env: AppEnv, fetcher: Fetch): GitHubApp | undefined {
  const appId = env.GITHUB_APP_ID?.trim();
  const privateKey = env.GITHUB_APP_PRIVATE_KEY?.trim();
  return appId && privateKey ? new GitHubApp({ appId, privateKey, fetch: fetcher }) : undefined;
}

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
 * readerFor is how a review reads one of the org's repositories: with an App token when the App is set, else with the
 * merge credential when `mergeOwner` is the org, else with the read-only token, else anonymously.
 */
export const readerFor = (settings: ReviewSettings, repo: string, mergeOwner?: string): Promise<GitHubRead> =>
  settings.reader(repo, mergeOwner);
