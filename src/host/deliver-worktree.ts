import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { NOT_OWN_WORKTREE } from "@/core/scm/host-failures.ts";
import { type Place, PlanError } from "@/host/plan.ts";

/**
 * A model wrote the files of a worktree a host delivers from (#399), so no git command may find the repository through
 * it. These are the folders git is given instead, after checking the worktree is still the one wboard made.
 */

/** OwnWorktree is a task's worktree and the folders git keeps for it in the main checkout, out of the agent's reach. */
export interface OwnWorktree {
  worktree: string;
  /** commonDir is the main checkout's `.git`, and adminDir this worktree's folder inside it. */
  commonDir: string;
  adminDir: string;
}

const fold = (path: string) => (process.platform === "win32" ? path.toLowerCase() : path);
const real = (path: string) => fold(realpathSync.native(path));

/** ownWorktree checks the worktree's folder, its `.git` file and its branch, and throws when any is not wboard's. */
export function ownWorktree({ repoDir, worktree, branch }: Place): OwnWorktree {
  const wrong = (why: string) => new PlanError(`${worktree} ${why}`, NOT_OWN_WORKTREE);
  try {
    // The host's root holds `repos/<repo>` and `worktrees/<repo>`.
    const root = dirname(dirname(repoDir));
    const commonDir = join(repoDir, ".git");
    const expected = fold(join(realpathSync.native(root), relative(root, worktree)));
    if (!lstatSync(worktree).isDirectory() || real(worktree) !== expected) throw wrong("is a link, or behind one");
    const dotGit = join(worktree, ".git");
    if (!lstatSync(dotGit).isFile()) throw wrong("has no `.git` file of a worktree");
    const named = /^gitdir: (.+?)\r?\n?$/.exec(readFileSync(dotGit, "utf8"))?.[1];
    if (!named) throw wrong("has a `.git` file that names no folder");
    const adminDir = resolve(worktree, named);
    if (fold(dirname(realpathSync.native(adminDir))) !== real(join(commonDir, "worktrees")))
      throw wrong("points at another repository");
    const back = resolve(adminDir, readFileSync(join(adminDir, "gitdir"), "utf8").trim());
    if (real(dirname(back)) !== expected) throw wrong("is not the folder its repository knows");
    const head = readFileSync(join(adminDir, "HEAD"), "utf8").trim();
    if (head !== `ref: refs/heads/${branch}`) throw wrong(`is not on ${branch}`);
    // A delivery would leave out the other side of a merge.
    for (const name of ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD"])
      if (lstatSync(join(adminDir, name), { throwIfNoEntry: false })) throw wrong(`has ${name}`);
    return { worktree, commonDir, adminDir };
  } catch (error) {
    throw error instanceof PlanError ? error : wrong(`cannot be checked: ${(error as Error).message}`);
  }
}
