import type { TaskRef } from "@/backend/managed-agents-map.ts";
import { type GitHubRead, githubGet } from "@/backend/review-policy/pull.ts";
import type { BaseChanges } from "@/core/verdict/staleness.ts";

/** The most files GitHub lists for one comparison. */
const LISTED_MAX = 300;

interface CompareJson {
  total_commits?: unknown;
  files?: unknown;
}

interface FileJson {
  filename?: unknown;
  previous_filename?: unknown;
}

/**
 * readBaseChanges lists the files changed on the base branch from syncBase to its tip. It never returns a partial list
 * as complete: `cut` is true when the count is over 300 or short of what GitHub reported. A read failure throws, and
 * the caller treats it as stale. A renamed file lists both names.
 */
export async function readBaseChanges(
  read: GitHubRead,
  ref: TaskRef,
  syncBase: string,
  baseTip: string,
): Promise<BaseChanges> {
  const path = `/compare/${encodeURIComponent(syncBase)}...${encodeURIComponent(baseTip)}?per_page=1&page=1`;
  const json = (await (await githubGet(read, ref, path, "application/vnd.github+json")).json()) as CompareJson;
  if (!Array.isArray(json.files)) throw new Error("GitHub gave no comparison");
  const paths = new Set<string>();
  for (const file of json.files as FileJson[]) {
    if (typeof file.filename !== "string") throw new Error("GitHub listed a file without a name");
    paths.add(file.filename);
    if (typeof file.previous_filename === "string") paths.add(file.previous_filename);
  }
  const reported = typeof json.total_commits === "number" ? json.total_commits : 0;
  // GitHub lists files on the first page only, at most 300 (as in compare.ts); a full list may hide more, and commits
  // with no listed files are a listing that fell short.
  const cut = json.files.length >= LISTED_MAX || (reported > 0 && json.files.length === 0);
  return { paths: [...paths], cut };
}
