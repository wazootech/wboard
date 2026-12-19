import { sha256Hex } from "@/core/log/hash.ts";
import type { Fetch } from "@/core/fetch.ts";
import { GitHubError } from "@/github/client.ts";
import type { FactoryFiles } from "@/factory/types.ts";

/** FactoryRead is what reading a repository's factory gives: no factory, or its files at one commit. */
export type FactoryRead =
  | { found: false }
  | {
      found: true;
      /** sha: the default branch head every file was read at. */
      sha: string;
      files: FactoryFiles;
      /** sources: `[path, sha256 of the raw bytes]`, sorted by path. */
      sources: [string, string][];
    };

interface TreeEntry {
  path?: unknown;
  mode?: unknown;
  type?: unknown;
}

const API = "https://api.github.com";

function failure(what: string, status: number): GitHubError {
  return new GitHubError(`could not read the factory: ${what} returned HTTP ${status}`);
}

/** parts splits `owner/name`, refusing anything else. */
function parts(repo: string): [string, string] {
  const [owner, name, ...rest] = repo.split("/");
  if (!owner || !name || rest.length > 0 || !/^[A-Za-z0-9_.-]+$/.test(owner + name))
    throw new GitHubError("the factory's repository must be owner/name");
  return [owner, name];
}

/**
 * readFactory reads `factory.yaml` and `workers/<name>/worker.md` from a repository's default branch as the person
 * whose token it is, every file at one commit. It returns `{found: false}` only when the file is a 404 while the
 * repository itself reads. A 404 on both, any other failure, a truncated tree, or a symlink or submodule on a read
 * path throws.
 */
export async function readFactory(repo: string, token: string, fetcher: Fetch): Promise<FactoryRead> {
  const [owner, name] = parts(repo);
  const base = `${API}/repos/${owner}/${name}`;
  const get = (url: string, raw: boolean) =>
    fetcher(url, {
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
  const probe = await get(`${base}/contents/factory.yaml`, false);
  if (probe.status === 404) {
    const repository = await get(base, false);
    if (repository.ok) return { found: false };
    throw failure("the repository", repository.status);
  }
  if (!probe.ok) throw failure("factory.yaml", probe.status);
  const branch = (await json(base, "the repository")).default_branch;
  if (typeof branch !== "string" || branch === "") throw new GitHubError("the repository has no default branch");
  const commit = await json(`${base}/commits/${encodeURIComponent(branch)}`, "the default branch");
  const sha = commit.sha;
  const tree = (commit.commit as { tree?: { sha?: unknown } } | undefined)?.tree?.sha;
  if (typeof sha !== "string" || typeof tree !== "string") throw new GitHubError("the default branch has no commit");
  const listing = await json(`${base}/git/trees/${tree}?recursive=1`, "the tree");
  if (listing.truncated !== false || !Array.isArray(listing.tree)) throw new GitHubError("the tree is truncated");
  const entries = listing.tree as TreeEntry[];
  const found = layout(entries);
  const sources: [string, string][] = [];
  const read = async (path: string): Promise<string> => {
    const response = await get(`${base}/contents/${path}?ref=${sha}`, true);
    if (!response.ok) throw failure(path, response.status);
    const bytes = new Uint8Array(await response.arrayBuffer());
    sources.push([path, sha256Hex(bytes)]);
    return new TextDecoder().decode(bytes);
  };
  const factory = await read("factory.yaml");
  const workers: Record<string, string> = {};
  for (const worker of found.workers) workers[worker] = await read(`workers/${worker}/worker.md`);
  sources.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const files: FactoryFiles = {
    factory,
    workers,
    directories: found.directories,
    workerDirectories: found.workerDirectories,
  };
  return { found: true, sha, files, sources };
}

interface Layout {
  workers: string[];
  directories: string[];
  workerDirectories: Record<string, string[]>;
}

/** layout reads the tree for the factory's paths, throwing on a symlink or submodule where a read path is. */
function layout(entries: TreeEntry[]): Layout {
  const out: Layout = { workers: [], directories: [], workerDirectories: {} };
  let factory = false;
  for (const entry of entries) {
    if (typeof entry.path !== "string") continue;
    const segments = entry.path.split("/");
    const onPath = entry.path === "factory.yaml" || segments[0] === "workers";
    if (onPath && (entry.mode === "120000" || entry.mode === "160000" || entry.type === "commit"))
      throw new GitHubError("the factory has a symlink or submodule on a read path");
    if (entry.path === "factory.yaml") factory = entry.type === "blob";
    if (segments.length === 1 && entry.type === "tree") out.directories.push(entry.path);
    if (segments[0] !== "workers") continue;
    const worker = segments[1];
    if (segments.length === 3 && worker !== undefined) {
      if (segments[2] === "worker.md" && entry.type === "blob") out.workers.push(worker);
      else (out.workerDirectories[worker] ??= []).push(segments[2] ?? "");
    }
  }
  if (!factory) throw new GitHubError("factory.yaml is not a file at the default branch head");
  return out;
}
