import type { GitHubAccess } from "@/backend/contract.ts";
import { orgAllowlist } from "@/github/allowlist.ts";
import { type AppEnv, appAllowlist, appFrom, REVIEW_PERMISSIONS } from "@/github/app-access.ts";
import { orgReviewPolicy } from "@/core/definition/policy.ts";
import type { ReviewSettings } from "@/backend/review-policy/reviewer.ts";
import type { GitHubApp } from "@/github/app-token.ts";
import type { Fetch } from "@/core/fetch.ts";
import { FIX_PERMISSIONS, githubAccess, MERGE_SECRET, orgSecret } from "@/github/access.ts";
import { knownDirectory } from "@/github/directory.ts";
import { githubMerge } from "@/github/merge.ts";
import { GITHUB_PROFILE } from "@/github/profile.ts";
import { githubRepoReader } from "@/github/repo-reader.ts";

/**
 * ReviewEnv is the Worker's review switch, `WBOARD_REVIEW=off`, its GitHub App, and its optional read-only GitHub
 * token, used only without the App. The per-org merge secrets are read by name; see github/access.ts.
 */
export interface ReviewEnv extends AppEnv {
  WBOARD_REVIEW?: string;
  GITHUB_REVIEW_TOKEN?: string;
}

/** GitHubCredentials are the secrets and App one org's review settings are built from. */
export interface GitHubCredentials {
  org: string;
  fetch: Fetch;
  /** reviewToken reads GitHub without an App, and should be read-only. */
  reviewToken?: string;
  /** mergeToken is the org's merge secret. */
  mergeToken?: string;
  /** mint makes a fixer's token for one of the org's repositories; the App's, unless a test supplies its own. */
  mint?: (repo: string) => Promise<GitHubAccess>;
  /** app mints read tokens, and fix tokens when `mint` is not given. */
  app?: GitHubApp;
}

/** unsupported is an operation the review loop never asks the provider for. */
const unsupported = async () => ({ ok: false, refusal: "unavailable", detail: "not used by review" }) as const;

/**
 * githubWriteSide is the part of ReviewSettings that talks to GitHub: the provider that merges and mints, the
 * directory that names repositories, and `reader`, how a review reads one of the org's repositories (with an App token
 * when the App is set, else with the merge secret when `mergeOwner` is the org, else the read-only token or none).
 */
export function githubWriteSide(c: GitHubCredentials): Pick<ReviewSettings, "provider" | "directory" | "reader"> {
  const directory = knownDirectory();
  const { app, org } = c;
  const mint =
    c.mint ?? (app && ((repo: string) => app.token({ org, repo, permissions: FIX_PERMISSIONS, fresh: true })));
  const write = {
    assign: unsupported,
    merge: githubMerge({ org, directory, fetch: c.fetch, ...(c.mergeToken && { token: c.mergeToken }) }),
    access: githubAccess({ org, directory, ...(mint && { mint }) }),
  };
  const reader: ReviewSettings["reader"] = async (repo, mergeOwner) => {
    if (app) {
      const { token } = await app.token({ org, repo, permissions: REVIEW_PERMISSIONS });
      return githubRepoReader({ fetch: c.fetch, token, directory });
    }
    const merge = mergeOwner?.toLowerCase() === org.toLowerCase() ? c.mergeToken : undefined;
    return githubRepoReader({ fetch: c.fetch, token: merge ?? c.reviewToken, directory });
  };
  return { provider: { profile: GITHUB_PROFILE, write }, directory, reader };
}

/**
 * reviewSettingsFor reads the Worker's review settings for one org: review is on, with the default policy, the org's
 * model allowlist, and the org's merge and fix credentials when they are set, unless switched off. With the App set,
 * it reads and fixes with App tokens; without it, it reads with `GITHUB_REVIEW_TOKEN` or anonymously.
 */
export function reviewSettingsFor(env: ReviewEnv, fetcher: Fetch, org: string): ReviewSettings | undefined {
  if (env.WBOARD_REVIEW?.trim().toLowerCase() === "off") return undefined;
  const app = appFrom(env, fetcher);
  const reviewToken = app ? undefined : env.GITHUB_REVIEW_TOKEN?.trim() || undefined;
  const allowedModels = app
    ? () => appAllowlist(app, org, fetcher)
    : () => orgAllowlist(org, { fetch: fetcher, token: reviewToken });
  const secret = (env as unknown as Readonly<Record<string, unknown>>)[orgSecret(MERGE_SECRET, org)];
  const mergeToken = (typeof secret === "string" ? secret.trim() : "") || undefined;
  const side = githubWriteSide({
    org,
    fetch: fetcher,
    ...(reviewToken && { reviewToken }),
    ...(mergeToken && { mergeToken }),
    ...(app && { app }),
  });
  return { policy: orgReviewPolicy(), payer: "org", allowedModels, ...side };
}
