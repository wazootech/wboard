import { GITHUB } from "@/core/scm/github.ts";
import type { RepoDirectory } from "@/core/scm/directory.ts";
import { mintRepoId } from "@/core/scm/repository.ts";
import { TransientError } from "@/core/scm/transient.ts";
import type { RepoRef } from "@/core/scm/types.ts";
import { type Fetch, GitHubError } from "@/github/client.ts";

const LOCATOR = /^[a-z0-9][a-z0-9-]*\/[a-z0-9._-]+$/;

/**
 * transitionalDirectory resolves `owner/repo` with one GET per locator per process. Its refs are process-local and
 * never stored. A repository renamed between lookups, found by its old and new names, gets two `repo_` IDs; #250's
 * org registry replaces this.
 */
export function transitionalDirectory(token: string, fetcher: Fetch = fetch): RepoDirectory {
  const byLocator = new Map<string, Promise<RepoRef | undefined>>();
  const locators = new Map<string, string>();

  const lookup = async (locator: string): Promise<RepoRef | undefined> => {
    const response = await fetcher(`https://api.github.com/repos/${locator}`, {
      headers: { authorization: `bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "wboard" },
    }).catch((cause: unknown) => {
      throw new TransientError(`GitHub GET /repos/${locator} failed: network error or timeout`, { cause });
    });
    if (response.status === 404) return undefined;
    if (!response.ok) {
      const message = `GitHub GET /repos/${locator} returned HTTP ${response.status}`;
      const transient = response.status === 403 || response.status === 429 || response.status >= 500;
      throw transient ? new TransientError(message) : new GitHubError(message);
    }
    const body = (await response.json().catch(() => {
      throw new GitHubError(`GitHub GET /repos/${locator} returned a body that is not JSON`);
    })) as { id?: unknown } | null;
    if (!body || typeof body.id !== "number") {
      throw new GitHubError(`GitHub GET /repos/${locator} returned no repository id`);
    }
    const ref: RepoRef = { repo: mintRepoId(), binding: { provider: GITHUB, id: String(body.id) } };
    locators.set(ref.repo, locator);
    return ref;
  };

  return {
    resolve(locator) {
      const key = locator.trim().toLowerCase();
      const name = key.split("/")[1];
      if (!LOCATOR.test(key) || name === "." || name === "..") return Promise.resolve(undefined);
      let found = byLocator.get(key);
      if (!found) {
        found = lookup(key);
        byLocator.set(key, found);
        // A failed or missing lookup is not remembered, so a later call may try again.
        const forget = () => byLocator.delete(key);
        found.then((ref) => ref ?? forget(), forget);
      }
      return found;
    },
    locatorOf: (ref) => locators.get(ref.repo),
  };
}
