import type { RepoDirectory } from "@/core/scm/directory.ts";
import type { ChangeRef } from "@/core/scm/types.ts";
import type { ChangeView } from "@/core/scm/view.ts";
import { changeViewOf } from "@/github/review-read.ts";
import { type GitHubRead, githubGet, refIn } from "@/github/rest.ts";

/**
 * readPull reads one pull request. It only reads: whether it is the writer's own is core's ownChange (#140). Unlike
 * the review reader, it throws a failed request as githubGet does.
 */
export async function readPull(read: GitHubRead, directory: RepoDirectory, change: ChangeRef): Promise<ChangeView> {
  const ref = refIn(directory, change.repo);
  const response = await githubGet(read, ref, `/pulls/${change.id}`, "application/vnd.github+json");
  return changeViewOf(change, `${ref.owner}/${ref.repo}`, await response.json());
}
