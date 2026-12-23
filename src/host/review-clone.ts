import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REFUSED } from "@/backend/review-policy/verdict.ts";
import { changesSince, cloneState } from "@/host/clone-state.ts";
import { commonDirOf, hostGit } from "@/host/host-git.ts";
import { PlanError } from "@/host/plan.ts";

/** ReviewCheckout is the folder one review reads, until it is removed. */
export interface ReviewCheckout {
  /** changed is why the review does not count, or undefined when the clone is as it was made. */
  changed(): string | undefined;
  remove(): void;
}

/** Checkout makes a reviewer's clone of `repoDir` at `sha` in the folder `cwd`. */
export type Checkout = (repoDir: string, cwd: string, sha: string) => ReviewCheckout;

/** MARKER is the file in a clone's `.git` that says wboard made the folder, so wboard may delete it. */
const MARKER = "wboard-review-clone";

/**
 * removeClone deletes a review clone, and nothing wboard did not make. `.git` goes last, so a removal that a locked
 * file stopped can be tried again.
 */
export function removeClone(cwd: string): void {
  if (!existsSync(cwd)) return;
  if (readdirSync(cwd).length > 0 && !existsSync(join(cwd, ".git", MARKER)))
    throw new PlanError(`${cwd} is not a review clone wboard made, so it is left alone; move it to run this review`);
  const gone = { recursive: true, force: true, maxRetries: 3, retryDelay: 200 };
  for (const name of readdirSync(cwd)) if (name !== ".git") rmSync(join(cwd, name), gone);
  rmSync(cwd, gone);
}

function git(args: string[]): string {
  const ran = hostGit(args);
  if (ran.code !== 0) throw new PlanError(`could not make the reviewer's clone: ${ran.stderr.trim()}`);
  return ran.stdout;
}

// The clone has no remote to fetch LFS files from, so they stay pointer files; a diff shows them that way too.
const NO_LFS = ["-c", "filter.lfs.smudge=", "-c", "filter.lfs.process=", "-c", "filter.lfs.required=false"];

/**
 * clone makes a repository with its own config and hooks: no template, no remote, no branch of its own. It borrows the
 * main checkout's objects (`alternates`), which git only reads, so it costs the disk of the work files alone. It copies
 * the `origin/*` refs, so a reviewer can still compare with the base branch.
 */
function clone(commonDir: string, cwd: string, sha: string): void {
  const dotGit = join(cwd, ".git");
  mkdirSync(dotGit, { recursive: true });
  writeFileSync(join(dotGit, MARKER), "");
  git(["init", "--quiet", "--template=", cwd]);
  const objects = join(commonDir, "objects").replaceAll("\\", "/");
  writeFileSync(join(dotGit, "objects", "info", "alternates"), `${objects}\n`);
  if (existsSync(join(commonDir, "shallow"))) copyFileSync(join(commonDir, "shallow"), join(dotGit, "shallow"));
  const refs = ["for-each-ref", "--format=%(objectname) %(refname)", "refs/remotes/origin"];
  writeFileSync(join(dotGit, "packed-refs"), git([`--git-dir=${commonDir}`, ...refs]));
  git(["-C", cwd, "config", "core.longpaths", "true"]);
  // The person's own hooks do not run for a checkout made for a reviewer.
  const hooks = ["-c", `core.hooksPath=${join(dotGit, "no-hooks")}`];
  git(["-C", cwd, ...hooks, ...NO_LFS, "checkout", "--quiet", "--detach", sha]);
}

/**
 * reviewClone is the real Checkout. Each review gets a new clone, so nothing a reviewer left is ever used again, and
 * its state is read before the reviewer starts and held in the host's memory, out of the reviewer's reach.
 */
export const reviewClone: Checkout = (repoDir, cwd, sha) => {
  const commonDir = commonDirOf(repoDir);
  removeClone(cwd);
  try {
    clone(commonDir, cwd, sha);
  } catch (error) {
    removeClone(cwd);
    throw error;
  }
  const before = cloneState(commonDir, cwd);
  return {
    changed() {
      let found: string | undefined;
      try {
        found = changesSince(before, commonDir, cwd);
      } catch {
        return `${REFUSED}its checkout could not be checked for changes, so the verdict does not count`;
      }
      return found && `${REFUSED}the reviewer changed ${found}. The verdict does not count`;
    },
    remove: () => removeClone(cwd),
  };
};
