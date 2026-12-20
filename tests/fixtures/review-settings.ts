import type { GitHubAccess } from "@/backend/contract.ts";
import { DEFAULT_REVIEW_POLICY } from "@/backend/review-policy/policy.ts";
import type { ReviewSettings } from "@/backend/review-policy/reviewer.ts";
import type { GitHubApp } from "@/github/app-token.ts";
import type { Fetch } from "@/github/client.ts";
import { githubWriteSide } from "@/github/review-settings.ts";

/** TestSettings are review settings a test gives as GitHub credentials, which `testSettings` turns into a provider. */
export interface TestSettings extends Partial<ReviewSettings> {
  /** org owns the credentials; a task in another org gets none. */
  org?: string;
  fetch?: Fetch;
  /** token is the read-only review token. */
  token?: string;
  mergeToken?: string;
  /** mint makes the fixer's token. */
  mint?: (repo: string) => Promise<GitHubAccess>;
  app?: GitHubApp;
}

/** testSettings builds ReviewSettings over `fetch`, with the credentials a test names. */
export function testSettings(fetch: Fetch, given: TestSettings = {}): ReviewSettings {
  const { org = "acme", fetch: own, token, mergeToken, mint, app, ...rest } = given;
  const side = githubWriteSide({
    org,
    fetch: own ?? fetch,
    ...(token && { reviewToken: token }),
    ...(mergeToken && { mergeToken }),
    ...(mint && { mint }),
    ...(app && { app }),
  });
  return { policy: DEFAULT_REVIEW_POLICY, payer: "org", allowedModels: async () => [], ...side, ...rest };
}
