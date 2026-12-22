import { GITHUB } from "@/core/scm/github.ts";
import type { RepoDirectory } from "@/core/scm/directory.ts";
import { mintRepoId } from "@/core/scm/repository.ts";
import { TransientError } from "@/core/scm/transient.ts";
import type { RepoRef } from "@/core/scm/types.ts";
import type { Fetch } from "@/core/fetch.ts";
import { GitHubError } from "@/github/client.ts";

const TIMEOUT_MS = 10_000;
const LOCATOR = /^[a-z0-9][a-z0-9-]*\/[a-z0-9._-]+$/;

/**
 * transitionalDirectory resolves `owner/repo` with one GET per locator per process. Its refs are process-local and
 * never stored. #250's org registry replaces this.
 */
export function transitionalDirectory(token: string, fetcher: Fetch = fetch): RepoDirectory {
  const byLocator = new Map<string, Promise<RepoRef | undefined>>();
  const locators = new Map<string, string>();
  // The numeric GitHub ID is stable across renames, so one repository keeps one minted ID.
  const byId = new Map<string, RepoRef["repo"]>();

  const lookup = async (locator: string): Promise<RepoRef | undefined> => {
    const response = await fetcher(`https://api.github.com/repos/${locator}`, {
      headers: { authorization: `bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "wboard" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }).catch((cause: unknown) => {
      throw new TransientError(`GitHub GET /repos/${locator} failed: network error or timeout`, { cause });
    });
    if (response.status === 404) return undefined;
    if (!response.ok) {
      const message = `GitHub GET /repos/${locator} returned HTTP ${response.status}`;
      const transient = response.status === 403 || response.status === 429 || response.status >= 500;
      throw transient ? new TransientError(message) : new GitHubError(message);
    }
    const body = (await response.json().catch((cause: unknown) => {
      if (cause instanceof SyntaxError) {
        throw new GitHubError(`GitHub GET /repos/${locator} returned a body that is not JSON`);
      }
      throw new TransientError(`GitHub GET /repos/${locator} failed: network error or timeout`, { cause });
    })) as { id?: unknown } | null;
    if (!body || typeof body.id !== "number") {
      throw new GitHubError(`GitHub GET /repos/${locator} returned no repository id`);
    }
    const id = String(body.id);
    const repo = byId.get(id) ?? mintRepoId();
    byId.set(id, repo);
    const ref: RepoRef = { repo, binding: { provider: GITHUB, id } };
    if (!locators.has(repo)) locators.set(repo, locator);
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

/**
 * knownDirectory resolves any `owner/repo` with no lookup, for code that acts on tasks it already holds. Its refs are
 * process-local and never stored; one locator keeps one ref for the life of the directory.
 */
export function knownDirectory(): RepoDirectory {
  const byLocator = new Map<string, RepoDirectory & { ref: RepoRef }>();
  const byRepo = new Map<string, string>();
  return {
    resolve: async (locator) => {
      const key = locator.trim().toLowerCase();
      const name = key.split("/")[1];
      if (!LOCATOR.test(key) || name === "." || name === "..") return undefined;
      let fixed = byLocator.get(key);
      if (!fixed) {
        fixed = fixedDirectory(key);
        byLocator.set(key, fixed);
        byRepo.set(fixed.ref.repo, key);
      }
      return fixed.ref;
    },
    locatorOf: (ref) => byRepo.get(ref.repo),
  };
}

/**
 * fixedDirectory is a directory of one repository whose locator is already known, for code that holds `owner/repo` and
 * reads it with no lookup. Its ref is process-local and never stored.
 */
export function fixedDirectory(locator: string): RepoDirectory & { ref: RepoRef } {
  const name = locator.toLowerCase();
  const ref: RepoRef = { repo: mintRepoId(), binding: { provider: GITHUB, id: name } };
  return {
    ref,
    resolve: async (found) => (found.trim().toLowerCase() === name ? ref : undefined),
    locatorOf: () => name,
  };
}
