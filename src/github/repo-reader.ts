import type { Fetch } from "@/core/fetch.ts";
import type { RepoDirectory } from "@/core/scm/directory.ts";
import type { RepoReader } from "@/core/scm/repo-reader.ts";
import { githubChecksReader } from "@/github/checks.ts";
import { githubSource as scopeSource } from "@/github/compare.ts";
import { githubGateReader } from "@/github/gate-reader.ts";
import { refIn } from "@/github/rest.ts";
import { githubReviewReader } from "@/github/review-read.ts";
import { offlineDirectory } from "@/github/review-source.ts";

/**
 * githubRepoReader reads repositories on GitHub with `token`, or anonymously without one, with GET requests only. It
 * resolves a locator with no request, through `directory` when given one, so its refs hold there too.
 */
export function githubRepoReader(read: { fetch: Fetch; token?: string; directory?: RepoDirectory }): RepoReader {
  const directory = read.directory ?? offlineDirectory();
  const deps = { fetch: read.fetch, ...(read.token && { token: read.token }), directory };
  return {
    reader: { ...githubReviewReader(deps), ...githubChecksReader(deps), ...githubGateReader(deps) },
    directory,
    scope: (repo) => scopeSource(deps, refIn(directory, repo)),
  };
}
