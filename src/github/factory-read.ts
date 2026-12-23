import { sha256Hex } from "@/core/log/hash.ts";
import type { Fetch } from "@/core/fetch.ts";
import { GITHUB } from "@/core/scm/github.ts";
import type { BindingRef } from "@/core/scm/types.ts";
import { GitHubError } from "@/github/client.ts";
import { layout, type TreeEntry } from "@/github/factory-layout.ts";
import type { FactoryFiles, FactoryRead } from "@/factory/types.ts";

const API = "https://api.github.com";

/** TIMEOUT_MS is the limit on each request, as for the other GitHub readers, so a slow GitHub cannot hold up a Start. */
const TIMEOUT_MS = 10_000;

function failure(what: string, status: number): GitHubError {
  return new GitHubError(`could not read the factory: ${what} returned HTTP ${status}`);
}

/** parts splits `owner/name`, refusing anything else, including `.` and `..`. */
function parts(repo: string): [string, string] {
  const [owner, name, ...rest] = repo.split("/");
  const bad = (part: string | undefined) => !part || part === "." || part === ".." || !/^[A-Za-z0-9_.-]+$/.test(part);
  if (bad(owner) || bad(name) || rest.length > 0 || !owner || !name)
    throw new GitHubError("the factory's repository must be owner/name");
  return [owner, name];
}

/** Api sends requests as the person whose token it is. */
interface Api {
  get(url: string, raw: boolean): Promise<Response>;
  json(url: string, what: string): Promise<Record<string, unknown>>;
}

function api(token: string, fetcher: Fetch): Api {
  const get = (url: string, raw: boolean) =>
    fetcher(url, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        authorization: `bearer ${token}`,
        accept: raw ? "application/vnd.github.raw+json" : "application/vnd.github+json",
        "user-agent": "wboard",
      },
    });
  const json = async (url: string, what: string): Promise<Record<string, unknown>> => {
    const response = await get(url, false);
    if (!response.ok) throw failure(what, response.status);
    const body: unknown = await response.json();
    if (typeof body !== "object" || body === null || Array.isArray(body))
      throw new GitHubError(`could not read the factory: ${what} gave no object`);
    return body as Record<string, unknown>;
  };
  return { get, json };
}

/** bindingOf is GitHub's ID in an answer about a repository, when it is one. */
const bindingOf = (id: unknown): BindingRef | undefined =>
  Number.isSafeInteger(id) ? { provider: GITHUB, id: String(id) } : undefined;

/**
 * head resolves the default branch to its commit and tree, reading the branch and never a tag of the same name. The
 * same answer gives GitHub's ID of the repository.
 */
async function head(base: string, github: Api): Promise<{ sha: string; tree: string; at?: BindingRef }> {
  const { default_branch: branch, id } = await github.json(base, "the repository");
  if (typeof branch !== "string" || branch === "") throw new GitHubError("the repository has no default branch");
  const ref = branch.split("/").map(encodeURIComponent).join("/");
  const commit = await github.json(`${base}/commits/heads/${ref}`, "the default branch");
  const tree = (commit.commit as { tree?: { sha?: unknown } } | undefined)?.tree?.sha;
  if (typeof commit.sha !== "string" || typeof tree !== "string")
    throw new GitHubError("the default branch has no commit");
  const at = bindingOf(id);
  return { sha: commit.sha, tree, ...(at && { at }) };
}

/**
 * readFactory reads `factory.yaml` and `workers/<name>/worker.md` from a repository's default branch as the person
 * whose token it is, every file at one commit. It returns `{found: false}` only when the file is a 404 while the
 * repository itself reads. A 404 on both, any other failure, a truncated tree, a symlink or submodule on a read
 * path, a bad worker name, or a file over the limits throws before any file is fetched.
 */
export async function readFactory(repo: string, token: string, fetcher: Fetch): Promise<FactoryRead> {
  const [owner, name] = parts(repo);
  const base = `${API}/repos/${owner}/${name}`;
  const github = api(token, fetcher);
  const probe = await github.get(`${base}/contents/factory.yaml`, false);
  if (probe.status === 404) {
    const repository = await github.get(base, false);
    const at = repository.ok && bindingOf(((await repository.json().catch(() => null)) as { id?: unknown } | null)?.id);
    if (repository.ok) return { found: false, ...(at && { at }) };
    throw failure("the repository", repository.status);
  }
  if (!probe.ok) throw failure("factory.yaml", probe.status);
  const { sha, tree, at } = await head(base, github);
  const listing = await github.json(`${base}/git/trees/${tree}?recursive=1`, "the tree");
  if (listing.truncated !== false || !Array.isArray(listing.tree)) throw new GitHubError("the tree is truncated");
  const found = layout(listing.tree as TreeEntry[]);
  const sources: [string, string][] = [];
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const read = async (path: string): Promise<string> => {
    const response = await github.get(`${base}/contents/${path}?ref=${sha}`, true);
    if (!response.ok) throw failure(path, response.status);
    const bytes = new Uint8Array(await response.arrayBuffer());
    sources.push([path, sha256Hex(bytes)]);
    try {
      return decoder.decode(bytes);
    } catch {
      throw new GitHubError(`could not read the factory: ${path} is not valid UTF-8`);
    }
  };
  const [factory, ...texts] = await Promise.all([
    read("factory.yaml"),
    ...found.workers.map((worker) => read(`workers/${worker}/worker.md`)),
  ]);
  const workers = Object.create(null) as Record<string, string>;
  found.workers.forEach((worker, i) => (workers[worker] = texts[i] as string));
  sources.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const files: FactoryFiles = {
    factory,
    workers,
    directories: found.directories,
    workerDirectories: found.workerDirectories,
  };
  return { found: true, sha, files, sources, ...(at && { at }) };
}
