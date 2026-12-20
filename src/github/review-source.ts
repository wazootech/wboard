import type { Fetch } from "@/core/fetch.ts";
import type { RepoDirectory } from "@/core/scm/directory.ts";
import { GITHUB } from "@/core/scm/github.ts";
import { mintRepoId } from "@/core/scm/repository.ts";
import type { ReviewSource } from "@/core/scm/review-source.ts";
import type { RepoRef } from "@/core/scm/types.ts";
import { githubReviewReader } from "@/github/review-read.ts";

/**
 * offlineDirectory resolves any locator to a process-local ref without a request. Its binding ID is the locator, not
 * GitHub's number, so use it only where nothing is stored or compared by ID.
 */
export function offlineDirectory(): RepoDirectory {
  const refs = new Map<string, RepoRef>();
  const locators = new Map<string, string>();
  return {
    resolve: async (locator) => {
      const key = locator.trim().toLowerCase();
      let ref = refs.get(key);
      if (!ref) {
        ref = { repo: mintRepoId(), binding: { provider: GITHUB, id: key } };
        refs.set(key, ref);
        locators.set(ref.repo, key);
      }
      return ref;
    },
    locatorOf: (ref) => locators.get(ref.repo),
  };
}

/** githubSource reads review material from GitHub with `read`, through `directory` (offline by default). */
export function githubSource(
  read: { fetch: Fetch; token?: string },
  directory: RepoDirectory = offlineDirectory(),
): ReviewSource {
  const token = read.token;
  return { reader: githubReviewReader({ fetch: read.fetch, ...(token && { token }), directory }), directory };
}
