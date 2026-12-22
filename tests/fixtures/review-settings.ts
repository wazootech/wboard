import type { GitHubAccess } from "@/backend/contract.ts";
import { DEFAULT_REVIEW_POLICY } from "@/core/definition/policy.ts";
import type { ReviewSettings } from "@/backend/review-policy/reviewer.ts";
import type { GitHubApp } from "@/github/app-token.ts";
import type { Fetch } from "@/core/fetch.ts";
import { repoIn, type RepoReader } from "@/core/scm/repo-reader.ts";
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

/** watchTokens wraps a fetch to say which token a reader's requests carry. */
export function watchTokens(inner: Fetch) {
  const sent: (string | undefined)[] = [];
  const fetch: Fetch = (url, init) => {
    sent.push(new Headers(init.headers).get("authorization")?.replace(/^bearer /, ""));
    return inner(url, init);
  };
  /** tokenOf reads a branch of `locator` through `source` and gives the token that read sent. */
  const tokenOf = async (source: RepoReader, locator = "acme/app") => {
    await source.reader.readBranchTip(await repoIn(source, locator), "main").catch(() => {});
    return sent.at(-1);
  };
  return { fetch, tokenOf };
}
