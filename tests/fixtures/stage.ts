import { COMMIT_FAILED } from "@/core/scm/host-failures.ts";
import { expect } from "bun:test";
import type { deliveryWorld } from "./delivery-world.ts";
import { git } from "./reviewer-repo.ts";

type World = ReturnType<typeof deliveryWorld>;

/** tracked commits files on the worktree's branch. */
export function tracked(world: World, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) world.write(path, text);
  git(world.place.worktree, "add", "-A", "-f");
  git(world.place.worktree, "commit", "--quiet", "-m", "more");
}

/** refused matches the error that says `said` on the board, or that git failed when no other is given. */
export const refused = (said = COMMIT_FAILED) => expect.objectContaining({ said });
