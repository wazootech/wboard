import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { REFUSED } from "@/backend/review-policy/verdict.ts";
import { changesSince, cloneState } from "@/host/clone-state.ts";
import { hostGit } from "@/host/host-git.ts";
import { PlanError } from "@/host/plan.ts";

/** ReviewCheckout is the folder one review reads, until it is removed. */
export interface ReviewCheckout {
  /** changed is why the review does not count, or undefined when it does; it logs the new files. */
  changed(log: (line: string) => void): string | undefined;
  remove(): void;
}

/** Checkout makes a reviewer's clone of `repoDir` at `sha` in the folder `cwd`, which is one run's own. */
export type Checkout = (repoDir: string, cwd: string, sha: string) => ReviewCheckout;

/** live holds the folders of the reviews in progress, which a cleanup leaves alone. */
const live = new Set<string>();

// A record is an empty file, named as its clone's folder, that says this host made the folder.
function drop(cwd: string, record: string): void {
  rmSync(cwd, { recursive: true, force: true });
  rmSync(record, { force: true });
}

/** removeEnded deletes, best effort, the clones this host made in `folder` for runs that are no longer in progress. */
function removeEnded(records: string, folder: string): void {
  for (const name of existsSync(records) ? readdirSync(records) : []) {
    const cwd = join(folder, name);
    try {
      if (!live.has(cwd)) drop(cwd, join(records, name));
    } catch {
      // A locked file keeps the folder and its record for a later review; this one goes on.
    }
  }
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
  git(["init", "--quiet", "--template=", cwd]);
  const objects = join(commonDir, "objects").replaceAll("\\", "/");
  writeFileSync(join(dotGit, "objects", "info", "alternates"), `${objects}\n`);
  if (existsSync(join(commonDir, "shallow"))) copyFileSync(join(commonDir, "shallow"), join(dotGit, "shallow"));
  const refs = ["for-each-ref", "--format=%(objectname) %(refname)", "refs/remotes/origin"];
  writeFileSync(join(dotGit, "packed-refs"), git([`--git-dir=${commonDir}`, ...refs]));
  git(["-C", cwd, "config", "core.longpaths", "true"]);
  git(["-C", cwd, ...NO_LFS, "checkout", "--quiet", "--detach", sha]);
}

/**
 * reviewClone is the real Checkout. Each run gets a new clone, so nothing a reviewer left is ever used again, and its
 * state is read before the reviewer starts and held in the host's memory, out of the reviewer's reach. It deletes only
 * folders it has a record of, in the checkout's `.git/wboard/reviews/`, and a folder it cannot delete waits.
 */
export const reviewClone: Checkout = (repoDir, cwd, sha) => {
  const commonDir = join(repoDir, ".git");
  const records = join(commonDir, "wboard", "reviews");
  removeEnded(records, dirname(cwd));
  if (existsSync(cwd)) throw new PlanError(`${cwd} exists and was not made for this run, so it is left alone`);
  const record = join(records, basename(cwd));
  mkdirSync(records, { recursive: true });
  writeFileSync(record, "");
  clone(commonDir, cwd, sha);
  const before = cloneState(commonDir, cwd);
  live.add(cwd);
  return {
    changed(log) {
      const { counted, added } = changesSince(before, commonDir, cwd);
      const first = added.slice(0, 3).join(", ");
      if (added.length > 0) log(`${cwd}: the reviewer left ${added.length} new file(s), such as ${first}`);
      return counted && `${REFUSED}the reviewer changed ${counted}. The verdict does not count`;
    },
    remove() {
      live.delete(cwd);
      drop(cwd, record);
    },
  };
};
