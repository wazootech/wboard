import type { TaskRef } from "@/backend/managed-agents-map.ts";
import { type GitHubRead, githubGet } from "@/github/rest.ts";
import type { ChangedFiles } from "@/core/scm/view.ts";
import { movedTo } from "@/core/verdict/modes.ts";
import type { SyncFile } from "@/core/verdict/sync-hash.ts";

/** The changed-file list and the head tree's modes, both pinned to commit SHAs, read once for a review's material and again for its facts. */

/** JSON_TYPE is GitHub's JSON media type. */
export const JSON_TYPE = "application/vnd.github+json";

interface FileJson {
  filename?: unknown;
  previous_filename?: unknown;
  sha?: unknown;
  status?: unknown;
  changes?: unknown;
}

/** UnlistedFiles is an answer that does not list every changed file by name and blob ID: the list is unknown. */
export class UnlistedFiles extends Error {}

/**
 * lineless is true for a changed file with no changed lines, for which GitHub may give a null blob ID, as for a chmod.
 * A binary edit can look the same here. Its diff is then not a bare mode change, so patchIdentityOf, which needs a
 * binary file's blob ID, gives no identity and a person reviews it.
 */
const lineless = (file: FileJson) => file.changes === 0 && (file.status === "modified" || file.status === "renamed");

/**
 * readFiles lists every path changed between two commits, and each file's blob sha. It compares the commits by SHA,
 * never by pull request number, so a branch that moves meanwhile cannot lend another commit's blobs to the head being
 * judged. GitHub lists a comparison's files on its first page, at most 300 (MAX_PATHS); a list that is not exactly
 * `count` long is refused.
 */
export async function readFiles(
  read: GitHubRead,
  ref: TaskRef,
  base: string,
  head: string,
  count: number,
): Promise<ChangedFiles> {
  const range = `/compare/${base}...${head}?per_page=1`;
  const listed = ((await (await githubGet(read, ref, range, JSON_TYPE)).json()) as { files?: unknown } | null)?.files;
  if (!Array.isArray(listed) || listed.length !== count)
    throw new UnlistedFiles("GitHub did not list every changed file");
  const paths: string[] = [];
  const files: SyncFile[] = [];
  for (const file of listed as (FileJson | null)[]) {
    if (typeof file?.filename !== "string") throw new UnlistedFiles("GitHub listed a file without a name");
    paths.push(file.filename);
    if (typeof file.previous_filename === "string") paths.push(file.previous_filename);
    const sha = typeof file.sha === "string" && file.sha !== "" ? file.sha : null;
    // A null sha adds nothing to the coverage hash, so an edit without a blob ID would never show there.
    if (sha === null && file.status !== "removed" && !lineless(file))
      throw new UnlistedFiles("GitHub gave no blob ID for a changed file");
    files.push({ path: file.filename, sha });
  }
  return { paths, files };
}

interface TreeJson {
  tree?: { path?: unknown; mode?: unknown }[];
  truncated?: unknown;
}

/**
 * treeModes reads the modes of `paths` in the head tree. A path the tree does not list is left out. It reads nothing
 * for no paths, and gives undefined when the read fails or the tree is cut short.
 */
export async function treeModes(
  read: GitHubRead,
  ref: TaskRef,
  head: string,
  paths: readonly string[],
): Promise<Record<string, string> | undefined> {
  const wanted = new Set(paths);
  const modes: Record<string, string> = {};
  if (wanted.size === 0) return modes;
  try {
    const json = (await (await githubGet(read, ref, `/git/trees/${head}?recursive=1`, JSON_TYPE)).json()) as TreeJson;
    if (json.truncated !== false || !Array.isArray(json.tree)) return undefined;
    for (const entry of json.tree)
      if (typeof entry.path === "string" && typeof entry.mode === "string" && wanted.has(entry.path))
        modes[entry.path] = entry.mode;
  } catch {
    return undefined;
  }
  return modes;
}

/**
 * headModes reads the modes of the paths a pure rename or copy moves to, from the head tree, since its diff header
 * gives none. It gives no modes when the tree is not read in full, so those paths stay unknown.
 */
export async function headModes(
  read: GitHubRead,
  ref: TaskRef,
  head: string,
  diff: string,
): Promise<Record<string, string>> {
  return (await treeModes(read, ref, head, movedTo(diff))) ?? {};
}
