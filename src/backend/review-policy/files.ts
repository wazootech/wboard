import type { TaskRef } from "@/backend/managed-agents-map.ts";
import { type GitHubRead, githubGet } from "@/backend/review-policy/pull.ts";
import { modeless } from "@/backend/review-policy/modes.ts";
import type { SyncFile } from "@/core/verdict/sync-hash.ts";

/** The changed-file list and the head tree's modes, read once for a review's material and again for its facts. */

const FILES_PAGE = 100;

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

/** readFiles lists every path the pull request touches, and each file's blob sha, in `ceil(count / 100)` reads. */
export async function readFiles(read: GitHubRead, ref: TaskRef, pull: number, count: number): Promise<ChangedFiles> {
  const paths: string[] = [];
  const files: SyncFile[] = [];
  for (let page = 1; files.length < count; page++) {
    const path = `/pulls/${pull}/files?per_page=${FILES_PAGE}&page=${page}`;
    const batch: unknown = await (await githubGet(read, ref, path, JSON_TYPE)).json();
    if (!Array.isArray(batch) || batch.length === 0) break;
    for (const file of batch as FileJson[]) {
      if (typeof file.filename !== "string") throw new Error("GitHub listed a file without a name");
      paths.push(file.filename);
      if (typeof file.previous_filename === "string") paths.push(file.previous_filename);
      files.push({ path: file.filename, sha: typeof file.sha === "string" ? file.sha : null });
    }
  }
  if (files.length !== count) throw new Error("GitHub did not list every changed file");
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
