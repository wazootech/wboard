import { COMMIT_FAILED } from "@/core/scm/host-failures.ts";
import { changedIn } from "@/host/deliver-check.ts";
import { deliveryGit } from "@/host/deliver-git.ts";
import { stageWork } from "@/host/deliver-stage.ts";
import { ownWorktree } from "@/host/deliver-worktree.ts";
import { expect } from "bun:test";
import type { deliveryWorld } from "./delivery-world.ts";
import { git } from "./reviewer-repo.ts";

type World = ReturnType<typeof deliveryWorld>;

/** stage stages the worktree's work and returns what its tree changes, as `status<tab>path`, or `path blob`. */
export async function stage(world: World, as: "status" | "sha" = "status"): Promise<string[]> {
  const head = git(world.repoDir, "rev-parse", "wboard-7");
  const made = await deliveryGit(ownWorktree(world.place));
  try {
    const tree = await stageWork(made, world.place.worktree, head);
    const changed = await changedIn(made, head, tree);
    return changed.map((file) => (as === "sha" ? `${file.path} ${file.sha}` : `${file.status}\t${file.path}`));
  } finally {
    made.remove();
  }
}

/** tracked commits files on the worktree's branch. */
export function tracked(world: World, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) world.write(path, text);
  git(world.place.worktree, "add", "-A", "-f");
  git(world.place.worktree, "commit", "--quiet", "-m", "more");
}

/** refused matches the error that says `said` on the board, or that git failed when no other is given. */
export const refused = (said = COMMIT_FAILED) => expect.objectContaining({ said });
