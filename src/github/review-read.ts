import type { Fetch } from "@/core/fetch.ts";
import type { MergedPull } from "@/core/log/override.ts";
import type { RepoDirectory } from "@/core/scm/directory.ts";
import { presentOf, unknownOf } from "@/core/scm/fact.ts";
import type { SourceReader } from "@/core/scm/provider.ts";
import { TransientError, Said } from "@/core/scm/transient.ts";
import type { ChangeRef, RepoRef } from "@/core/scm/types.ts";
import type { ChangeView } from "@/core/scm/view.ts";
import { GitHubError } from "@/github/client.ts";
import { pathsOf } from "@/github/diff-paths.ts";

/** ReviewReadDeps are what reading a review's material needs: a read-only token or none, a transport, a directory. */
export interface ReviewReadDeps {
  token?: string;
  fetch: Fetch;
  directory: RepoDirectory;
}

/** ReviewReader is the part of a provider's read side that review material uses. */
export type ReviewReader = Pick<SourceReader, "readChange" | "readWorkItemText" | "readPatch">;

const TIMEOUT_MS = 10_000;
/** MERGEABLE_STATES are GitHub's `mergeable_state` values under which wboard may merge. */
const MERGEABLE_STATES: readonly unknown[] = ["clean", "has_hooks", "unstable"];

interface PullJson {
  state?: unknown;
  merged?: unknown;
  merge_commit_sha?: unknown;
  merged_by?: { id?: unknown } | null;
  draft?: unknown;
  html_url?: unknown;
  mergeable?: unknown;
  mergeable_state?: unknown;
  changed_files?: unknown;
  base?: { sha?: unknown; ref?: unknown; repo?: { full_name?: unknown; default_branch?: unknown } | null };
  head?: { sha?: unknown; ref?: unknown; repo?: { full_name?: unknown } | null };
}

const lower = (value: unknown) => (typeof value === "string" ? value.toLowerCase() : undefined);

/** mergeOf is a merged pull request's merge commit and merging account, when GitHub names the commit. */
function mergeOf({ merged, merge_commit_sha: sha, merged_by: by }: PullJson): MergedPull | undefined {
  if (merged !== true || typeof sha !== "string") return undefined;
  return { sha, ...(typeof by?.id === "number" && { byId: by.id }) };
}

/** githubReviewReader reads a change, its issue's words and its patch with GET requests only. */
export function githubReviewReader(deps: ReviewReadDeps): ReviewReader {
  const get = async (repo: RepoRef, path: string, accept: string): Promise<Response> => {
    const locator = deps.directory.locatorOf(repo);
    if (!locator) throw new GitHubError("the repository is not known to this directory");
    const headers: Record<string, string> = { accept, "user-agent": "wboard" };
    if (deps.token) headers.authorization = `bearer ${deps.token}`;
    const url = `https://api.github.com/repos/${locator}${path}`;
    const response = await deps
      .fetch(url, { method: "GET", headers, signal: AbortSignal.timeout(TIMEOUT_MS) })
      .catch((cause: unknown) => {
        const why = cause instanceof Error && /timeout|abort/i.test(cause.name) ? "timed out" : "network error";
        throw new TransientError(`GitHub GET ${path} failed: ${why}`, { cause });
      });
    if (response.ok) return response;
    // The message holds the status and path only: a 403 body can name the caller's account or address.
    const message = `GitHub returned HTTP ${response.status} for ${path}`;
    const transient = response.status === 403 || response.status === 429 || response.status >= 500;
    throw transient ? new TransientError(message) : new GitHubError(message);
  };
  return {
    readChange: async (change) => {
      const raw = await json(get(change.repo, `/pulls/${change.id}`, JSON_TYPE));
      return changeViewOf(change, deps.directory.locatorOf(change.repo) ?? "", raw);
    },
    readWorkItemText: async (item) => {
      const issue = (await json(get(item.repo, `/issues/${item.id}`, JSON_TYPE))) as {
        title?: unknown;
        body?: unknown;
      };
      return {
        title: typeof issue?.title === "string" ? issue.title : "",
        body: typeof issue?.body === "string" ? issue.body : "",
      };
    },
    readPatch: async (pin) => {
      const range = `${pin.base.id}...${pin.head.id}`;
      const text = await body(get(pin.change.repo, `/compare/${range}`, "application/vnd.github.diff"), (r) =>
        r.text(),
      );
      return { text, paths: pathsOf(text), modes: unknownOf("file modes are read with the tree, not the diff") };
    },
  };
}

const JSON_TYPE = "application/vnd.github+json";

/** body reads a response body, turning a failure partway into a TransientError. */
async function body<T>(response: Promise<Response>, read: (r: Response) => Promise<T>): Promise<T> {
  const r = await response;
  try {
    return await read(r);
  } catch (cause) {
    if (cause instanceof SyntaxError) throw new GitHubError("GitHub returned a body that is not JSON");
    throw new TransientError("GitHub failed while sending a body: network error or timeout", { cause });
  }
}
const json = (response: Promise<Response>): Promise<unknown> => body(response, (r) => r.json());

/**
 * changeViewOf maps one pull request answer of the repository `locator` to a ChangeView, so the changed-file count and
 * the head come from the same response. It throws when the pull request targets another repository or has no commits;
 * whether it is the writer's own is core's ownChange.
 */
export function changeViewOf(change: ChangeRef, locator: string, raw: unknown): ChangeView {
  const pull = (raw ?? {}) as PullJson;
  if (lower(pull.base?.repo?.full_name) !== locator)
    throw new Said("the pull request does not target the work item's repository");
  const [baseSha, headSha] = [pull.base?.sha, pull.head?.sha];
  if (typeof baseSha !== "string" || typeof headSha !== "string") throw new Said("the pull request has no commits");
  const defaultBranch = pull.base?.repo?.default_branch;
  const unknown = pull.mergeable === null || pull.mergeable === undefined || pull.mergeable_state === "unknown";
  const mergeable = pull.mergeable === true && MERGEABLE_STATES.includes(pull.mergeable_state);
  const head = { repo: change.repo, id: headSha };
  const merge = mergeOf(pull);
  const url = typeof pull.html_url === "string" ? pull.html_url : `https://github.com/${locator}/pull/${change.id}`;
  return {
    ref: { ref: change, locator: `${locator}#${change.id}`, url },
    status: pull.state === "open" ? "open" : pull.merged === true ? "merged" : "closed",
    draft: pull.draft === true,
    evaluation: {
      at: head,
      checks: unknownOf("not read with the change"),
      review: unknownOf("not read on this path"),
      mergeable: unknown ? unknownOf("GitHub is still working out mergeability") : presentOf(mergeable),
      requested: [],
    },
    messages: [],
    pin: { change, base: { repo: change.repo, id: baseSha }, head, patch: null },
    source: typeof pull.head?.ref === "string" ? pull.head.ref : "",
    target: typeof pull.base?.ref === "string" ? pull.base.ref : "",
    targetIsDefault: typeof defaultBranch === "string" && defaultBranch !== "" && pull.base?.ref === defaultBranch,
    fromFork: lower(pull.head?.repo?.full_name) !== locator,
    changedCount:
      typeof pull.changed_files === "number" ? presentOf(pull.changed_files) : unknownOf("changed_files is missing"),
    ...(merge && { merge }),
  };
}
