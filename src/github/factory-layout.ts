import { GitHubError } from "@/github/client.ts";
import { LIMITS, safeName, WORKER_NAME } from "@/factory/limits.ts";

/** TreeEntry is one entry of a git tree listing, every field untrusted. */
export interface TreeEntry {
  path?: unknown;
  mode?: unknown;
  type?: unknown;
  size?: unknown;
}

/** Layout is what the tree says about the factory's files, checked before any content is fetched. */
export interface Layout {
  workers: string[];
  directories: string[];
  workerDirectories: Record<string, string[]>;
}

function refuse(reason: string): GitHubError {
  return new GitHubError(`could not read the factory: ${reason}`);
}

function size(entry: TreeEntry, path: string): number {
  if (typeof entry.size !== "number" || !Number.isFinite(entry.size) || entry.size < 0)
    throw refuse(`${safeName(path)} has no size in the tree`);
  return entry.size;
}

/** layout reads the tree for the factory's paths. It throws on a symlink or submodule on a read path, a bad worker name, or a file over LIMITS. */
export function layout(entries: TreeEntry[]): Layout {
  const out: Layout = {
    workers: [],
    directories: [],
    workerDirectories: Object.create(null) as Record<string, string[]>,
  };
  let factory = false;
  let total = 0;
  for (const entry of entries) {
    if (typeof entry.path !== "string") continue;
    const segments = entry.path.split("/");
    const link = entry.mode === "120000" || entry.mode === "160000" || entry.type === "commit";
    if (link && (entry.path === "factory.yaml" || segments[0] === "workers"))
      throw refuse("a symlink or submodule is on a read path");
    if (segments.length === 1 && (entry.type === "tree" || link)) out.directories.push(entry.path);
    if (entry.path === "factory.yaml") {
      factory = entry.type === "blob";
      if (factory && size(entry, entry.path) > LIMITS.factoryBytes) throw refuse("factory.yaml is over 32 KiB");
      total += factory ? size(entry, entry.path) : 0;
    }
    const worker = segments[1];
    if (segments[0] !== "workers" || segments.length !== 3 || worker === undefined) continue;
    if (!WORKER_NAME.test(worker)) throw refuse(`worker name ${safeName(worker)} is not allowed`);
    if (segments[2] === "worker.md" && entry.type === "blob") {
      const bytes = size(entry, entry.path);
      if (bytes > LIMITS.workerBytes) throw refuse(`workers/${worker}/worker.md is over 64 KiB`);
      total += bytes;
      out.workers.push(worker);
    } else (out.workerDirectories[worker] ??= []).push(segments[2] ?? "");
  }
  if (!factory) throw refuse("factory.yaml is not a file at the default branch head");
  if (out.workers.length > LIMITS.workers) throw refuse("more than 32 workers");
  if (total > LIMITS.totalBytes) throw refuse("the files total over 512 KiB");
  return out;
}
