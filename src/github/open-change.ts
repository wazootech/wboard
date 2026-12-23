import type { Fetch } from "@/core/fetch.ts";
import type { RepoDirectory } from "@/core/scm/directory.ts";
import type { ChangeLink, ChangeOpener, ChangeText } from "@/core/scm/provider.ts";
import type { RepoRef } from "@/core/scm/types.ts";
import { ProviderAnswerError, Said } from "@/core/scm/transient.ts";
import { GITHUB_TIMEOUT_MS, githubGet, refIn } from "@/github/rest.ts";

/** Finding and opening a pull request with the person's own token, for work a host delivers (#399). */

/** ChangeOpenerDeps are what opening a pull request needs: the person's token, a transport and a directory. */
export interface ChangeOpenerDeps {
  token: string;
  fetch: Fetch;
  directory: RepoDirectory;
}

interface PullJson {
  number?: unknown;
  html_url?: unknown;
  state?: unknown;
  base?: { ref?: unknown } | null;
  head?: { ref?: unknown; sha?: unknown; repo?: { full_name?: unknown } | null } | null;
}

/** The forms of a github.com remote that name a repository; a token or user before the host is the person's own. */
const REMOTE = /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com(?::22)?\/)([^?#]+)$/;

/** githubPushUrl returns `configured` when it is a github.com remote of `locator` (`owner/name`). */
export function githubPushUrl(locator: string, configured: string): string | undefined {
  const path = REMOTE.exec(configured)?.[1]
    ?.replace(/\/$/, "")
    .replace(/\.git$/, "");
  return path?.toLowerCase() === locator.toLowerCase() ? configured : undefined;
}

const UNREADABLE = "GitHub answered with a pull request wboard cannot read";

function linkOf(pull: PullJson | null): ChangeLink {
  const { number, html_url: url, state, head } = pull ?? {};
  if (typeof number !== "number" || typeof url !== "string" || typeof head?.sha !== "string")
    throw new Said(UNREADABLE);
  return { id: String(number), url, open: state === "open", head: head.sha };
}

/** githubChangeOpener is GitHub's ChangeOpener. */
export function githubChangeOpener(deps: ChangeOpenerDeps): ChangeOpener {
  const { directory, fetch, token } = deps;
  const read = { fetch, token };
  const get = async (repo: RepoRef, path: string): Promise<unknown> =>
    (await githubGet(read, refIn(directory, repo), path, "application/vnd.github+json")).json();

  const defaultOf = async (repo: RepoRef): Promise<string> => {
    const found = (await get(repo, "")) as { default_branch?: unknown } | null;
    if (typeof found?.default_branch !== "string") throw new Said("GitHub did not say which branch is the default");
    return found.default_branch;
  };

  const findFrom = async (repo: RepoRef, branch: string): Promise<ChangeLink[]> => {
    const { owner, repo: name } = refIn(directory, repo);
    const head = encodeURIComponent(`${owner}:${branch}`);
    const found = await get(repo, `/pulls?head=${head}&state=all&per_page=100`);
    if (!Array.isArray(found)) throw new Said(UNREADABLE);
    const base = await defaultOf(repo);
    // A fork of the same owner may have a branch of this name, and one into another base is not the work item's.
    const own = `${owner}/${name}`.toLowerCase();
    const ours = (pull: PullJson | null) =>
      String(pull?.head?.repo?.full_name).toLowerCase() === own &&
      pull?.head?.ref === branch &&
      pull.base?.ref === base;
    return (found as (PullJson | null)[]).filter(ours).map(linkOf);
  };

  const post = async (repo: RepoRef, text: ChangeText, base: string): Promise<ChangeLink> => {
    const { owner, repo: name } = refIn(directory, repo);
    const response = await fetch(`https://api.github.com/repos/${owner}/${name}/pulls`, {
      method: "POST",
      headers: {
        accept: "application/vnd.github+json",
        authorization: `bearer ${token}`,
        "content-type": "application/json",
        "user-agent": "wboard",
      },
      body: JSON.stringify({ title: text.title, body: text.body, head: text.branch, base }),
      signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
    });
    if (!response.ok) throw new ProviderAnswerError(`GitHub returned HTTP ${response.status} for /pulls`, false);
    return linkOf((await response.json()) as PullJson);
  };

  return {
    directory,
    pushUrl: (repo, configured) => githubPushUrl(directory.locatorOf(repo) ?? "", configured),
    findFrom,
    openFrom: async (repo, text) => {
      const base = await defaultOf(repo);
      if (base === text.branch) throw new Said("there is no base branch to open into");
      try {
        return await post(repo, text, base);
      } catch (error) {
        // One may be open already, or the answer to this request was lost after GitHub made it.
        const open = (await findFrom(repo, text.branch)).find((link) => link.open);
        if (open) return open;
        throw error;
      }
    },
  };
}
