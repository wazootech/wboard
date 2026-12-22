import type { TaskRef } from "@/backend/managed-agents-map.ts";
import { type GitHubRead, githubGet } from "@/backend/review-policy/pull.ts";
import { modeless } from "@/backend/review-policy/modes.ts";
import type { SyncFile } from "@/core/verdict/sync-hash.ts";

/** The changed-file list and the head tree's modes, both pinned to commit SHAs, read once for a review's material and again for its facts. */

/** JSON_TYPE is GitHub's JSON media type. */
export const JSON_TYPE = "application/vnd.github+json";

interface FileJson {
  filename?: unknown;
  previous_filename?: unknown;
  sha?: unknown;
}

/** ChangedFiles is a pull request's changed files: every path (both sides of a rename), and each file's blob sha. */
export interface ChangedFiles {
  paths: string[];
  files: SyncFile[];
}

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
  const listed = ((await (await githubGet(read, ref, range, JSON_TYPE)).json()) as { files?: unknown }).files;
  if (!Array.isArray(listed) || listed.length !== count) throw new Error("GitHub did not list every changed file");
  const paths: string[] = [];
  const files: SyncFile[] = [];
  for (const file of listed as FileJson[]) {
    if (typeof file.filename !== "string") throw new Error("GitHub listed a file without a name");
    paths.push(file.filename);
    if (typeof file.previous_filename === "string") paths.push(file.previous_filename);
    files.push({ path: file.filename, sha: typeof file.sha === "string" ? file.sha : null });
  }
  return { paths, files };
}

interface TreeJson {
  tree?: { path?: unknown; mode?: unknown }[];
  truncated?: unknown;
}

/**
 * headModes reads the modes of the paths a pure rename or copy moves to, from the head tree, since its diff header
 * gives none. It reads nothing when every header has a mode, and gives no modes when the read fails or the tree is cut
 * short, so those paths stay unknown.
 */
export async function headModes(
  read: GitHubRead,
  ref: TaskRef,
  head: string,
  diff: string,
): Promise<Record<string, string>> {
  const wanted = new Set(modeless(diff).flatMap((file) => (file.renamedTo === undefined ? [] : [file.renamedTo])));
  const modes: Record<string, string> = {};
  if (wanted.size === 0) return modes;
  try {
    const json = (await (await githubGet(read, ref, `/git/trees/${head}?recursive=1`, JSON_TYPE)).json()) as TreeJson;
    if (json.truncated !== false || !Array.isArray(json.tree)) return modes;
    for (const entry of json.tree)
      if (typeof entry.path === "string" && typeof entry.mode === "string" && wanted.has(entry.path))
        modes[entry.path] = entry.mode;
  } catch {
    return {};
  }
  return modes;
}

/** binaryShasOf maps each changed file's path to its blob sha, for the patch identity of a binary file. */
export function binaryShasOf(files: SyncFile[]): Record<string, string> {
  const shas: Record<string, string> = {};
  for (const file of files) if (file.sha !== null) shas[file.path] = file.sha;
  return shas;
}
