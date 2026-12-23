import type { TaskRef } from "@/backend/managed-agents-map.ts";
import { type GitHubRead, githubGet } from "@/github/rest.ts";
import type { BaseChanges } from "@/core/verdict/staleness.ts";
import { Said } from "@/core/scm/transient.ts";
import { fromGitHub } from "@/core/scm/note.ts";

/** The most files GitHub lists for one comparison. */
const LISTED_MAX = 300;

interface CompareJson {
  status?: unknown;
  total_commits?: unknown;
  files?: unknown;
  base_commit?: CommitJson | null;
  commits?: unknown;
}

interface CommitJson {
  sha?: unknown;
  commit?: { tree?: { sha?: unknown } | null } | null;
}

interface FileJson {
  filename?: unknown;
  previous_filename?: unknown;
}

/**
 * sameTree is true when the answer proves nothing changed: the one commit since syncBase is the tip, and it has
 * syncBase's tree, as an empty commit does. With more commits the page does not hold the tip.
 */
function sameTree(json: CompareJson, baseTip: string): boolean {
  if (json.total_commits !== 1 || !Array.isArray(json.commits)) return false;
  const tip = json.commits[0] as CommitJson | null | undefined;
  const tree = tip?.commit?.tree?.sha;
  return tip?.sha === baseTip && typeof tree === "string" && tree === json.base_commit?.commit?.tree?.sha;
}

/**
 * readBaseChanges lists the files changed on the base branch from syncBase to its tip. It never returns a partial list
 * as complete: `cut` is true unless GitHub counts the commits and lists under 300 files, or proves the tree did not
 * change. A read failure throws, and the caller treats it as stale. A renamed file lists both names.
 */
export async function readBaseChanges(
  read: GitHubRead,
  ref: TaskRef,
  syncBase: string,
  baseTip: string,
): Promise<BaseChanges> {
  if (syncBase === baseTip) return { paths: [], cut: false };
  const path = `/compare/${encodeURIComponent(syncBase)}...${encodeURIComponent(baseTip)}?per_page=1&page=1`;
  const json = await githubGet(read, ref, path, "application/vnd.github+json")
    .then((response) => response.json() as Promise<CompareJson | null>)
    .catch((error: unknown) => {
      throw fromGitHub(error);
    });
  if (!Array.isArray(json?.files)) throw new Said("GitHub gave no comparison");
  const paths = new Set<string>();
  for (const file of json.files as (FileJson | null)[]) {
    if (typeof file?.filename !== "string") throw new Said("GitHub listed a file without a name");
    paths.add(file.filename);
    if (typeof file.previous_filename === "string") paths.add(file.previous_filename);
  }
  const commits = json.total_commits;
  const counted = typeof commits === "number" && Number.isInteger(commits) && commits > 0;
  // GitHub lists files on the first page only, at most 300 (as in compare.ts); a full list may hide more. No files
  // for a moved tip is a listing that fell short, unless the trees match.
  const listed = json.files.length > 0 ? json.files.length < LISTED_MAX : sameTree(json, baseTip);
  // A three-dot compare lists only changes from the merge base, so a base that was rewound or diverged from syncBase
  // (anything but "ahead") hides the files that changed on the old side: treat it, and a missing status, as cut.
  const cut = json.status !== "ahead" || !counted || !listed;
  return { paths: [...paths], cut };
}
