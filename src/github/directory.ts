import { GITHUB } from "@/core/scm/github.ts";
import type { RepoDirectory } from "@/core/scm/directory.ts";
import { mintRepoId } from "@/core/scm/repository.ts";
import { TransientError } from "@/core/scm/transient.ts";
import type { RepoRef } from "@/core/scm/types.ts";
import { type Fetch, GitHubError } from "@/github/client.ts";

/**
 * transitionalDirectory resolves `owner/repo` with one GET per locator per process. Its refs are process-local and
 * never stored; #250's org registry replaces it.
 */
export function transitionalDirectory(token: string, fetcher: Fetch = fetch): RepoDirectory {
  const byLocator = new Map<string, Promise<RepoRef | undefined>>();
  const locators = new Map<string, string>();

  const lookup = async (locator: string): Promise<RepoRef | undefined> => {
    const response = await fetcher(`https://api.github.com/repos/${locator}`, {
      headers: { authorization: `bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "wboard" },
    });
    if (response.status === 404) return undefined;
    if (!response.ok) {
      const message = `GitHub GET /repos/${locator} returned HTTP ${response.status}`;
      const transient = response.status === 403 || response.status === 429 || response.status >= 500;
      throw transient ? new TransientError(message) : new GitHubError(message);
    }
    const body = (await response.json()) as { id?: unknown };
    if (typeof body.id !== "number") throw new GitHubError(`GitHub GET /repos/${locator} returned no repository id`);
    const ref: RepoRef = { repo: mintRepoId(), binding: { provider: GITHUB, id: String(body.id) } };
    locators.set(ref.repo, locator);
    return ref;
  };

  return {
    resolve(locator) {
      const key = locator.toLowerCase();
      let found = byLocator.get(key);
      if (!found) {
        found = lookup(key);
        byLocator.set(key, found);
        // A failed lookup is not remembered, so a later call may try again.
        found.catch(() => byLocator.delete(key));
      }
      return found;
    },
    locatorOf: (ref) => locators.get(ref.repo),
  };
}
