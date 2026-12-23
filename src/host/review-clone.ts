import { GIT_FAILED, IN_THE_WAY } from "@/core/scm/host-failures.ts";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { REFUSED } from "@/backend/review-policy/verdict.ts";
import { changesSince, cloneState } from "@/host/clone-state.ts";
import { hostGit } from "@/host/host-git.ts";
import { alive } from "@/host/open-runs.ts";
import { PlanError } from "@/host/plan.ts";

/** ReviewCheckout is the folder one review reads, until it is removed. */
export interface ReviewCheckout {
  /** changed is why the review does not count, or undefined when it does; it logs the new files. */
  changed(log: (line: string) => void): string | undefined;
  remove(): void;
}

/** Checkout makes a reviewer's clone of `repoDir` at `sha` in the folder `cwd`, which is one run's own. */
export type Checkout = (repoDir: string, cwd: string, sha: string, log: (line: string) => void) => ReviewCheckout;

/** live holds the folders of the reviews in progress, which a cleanup leaves alone. */
const live = new Set<string>();

/** MARKER is the file in a clone's `.git` that says wboard made the folder. */
const MARKER = "wboard-review-clone";

// A record is a file named as its clone's folder, holding the process ID of the host that made the folder.
/**
 * check throws unless `folder` is a real folder that no link leads to from the host's `root`: a reviewer could swap a
 * clone, or a folder above it, for a link to anything the person has.
 */
function check(root: string, folder: string): void {
  const fold = (path: string) => (process.platform === "win32" ? path.toLowerCase() : path);
  const expected = join(realpathSync.native(root), relative(root, folder));
  if (!lstatSync(folder).isDirectory() || fold(realpathSync.native(folder)) !== fold(expected))
    throw new Error(`${folder} is a link, or is reached through one, so it is left alone`);
}

/** drop deletes a clone, then its record. It stops, keeping both, at the first path that is not clearly the clone's. */
function drop(root: string, cwd: string, record: string): void {
  // rmSync removes a link it meets and never follows it, so only the folders named to it here need checking.
  const gone = { recursive: true, force: true };
  const empty = (folder: string, last: string) => {
    for (const name of readdirSync(folder)) {
      if (name === last) continue;
      check(root, folder);
      rmSync(join(folder, name), gone);
    }
  };
  if (lstatSync(cwd, { throwIfNoEntry: false })) {
    // `.git` and then its marker go last, so a clone that is only partly removed is still recognized later.
    check(root, cwd);
    empty(cwd, ".git");
    const dotGit = join(cwd, ".git");
    if (lstatSync(dotGit, { throwIfNoEntry: false })?.isDirectory()) empty(dotGit, MARKER);
    check(root, cwd);
    rmSync(cwd, gone);
  }
  rmSync(record, { force: true });
}

/**
 * ended says whether a record is for a run that has ended; when in doubt, such as a process ID that runs again as
 * something else, it says no. It throws for a folder that is not a clone wboard made: a record can be planted, so the
 * folder needs a review clone's name, and its marker or nothing in it.
 */
function ended(cwd: string, record: string): boolean {
  const owner = Number(readFileSync(record, "utf8"));
  if (!(owner > 0) || (owner === process.pid ? live.has(cwd) : alive(owner))) return false;
  if (!lstatSync(cwd, { throwIfNoEntry: false })) return true;
  const ours = existsSync(join(cwd, ".git", MARKER)) || readdirSync(cwd).length === 0;
  if (!/-review-[\w-]+$/.test(cwd) || !ours)
    throw new Error("it is not a review clone wboard made, so it is left alone");
  return true;
}

/** removeEnded deletes, best effort, the clones in `folder` that wboard made for runs that have ended. */
function removeEnded(root: string, records: string, folder: string, log: (line: string) => void): void {
  for (const name of existsSync(records) ? readdirSync(records) : []) {
    const cwd = join(folder, name);
    const record = join(records, name);
    try {
      if (ended(cwd, record)) drop(root, cwd, record);
    } catch (error) {
      // The folder and its record stay for a later review; this one goes on.
      log(`could not remove ${cwd}: ${(error as Error).message}`);
    }
  }
}

function git(args: string[]): string {
  const ran = hostGit(args);
  if (ran.code !== 0) throw new PlanError(`could not make the reviewer's clone: ${ran.stderr.trim()}`, GIT_FAILED);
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
  // A relative `core.hooksPath` of the person's would run the pull request's own hooks on the host.
  const here = ["-C", cwd, "-c", `core.hooksPath=${join(dotGit, "no-hooks")}`];
  git([...here, "config", "core.longpaths", "true"]);
  git([...here, ...NO_LFS, "checkout", "--quiet", "--detach", sha]);
}

/**
 * reviewClone is the real Checkout. Each run gets a new clone, so nothing a reviewer left is ever used again, and its
 * state is read before the reviewer starts and held in the host's memory, out of the reviewer's reach. It records each
 * folder in the checkout's `.git/wboard/reviews/`, so a later review can delete what an ended run left.
 */
export const reviewClone: Checkout = (repoDir, cwd, sha, log) => {
  // The host's root holds `repos/<repo>` and `worktrees/<repo>`.
  const root = dirname(dirname(repoDir));
  const commonDir = join(repoDir, ".git");
  const records = join(commonDir, "wboard", "reviews");
  removeEnded(root, records, dirname(cwd), log);
  if (existsSync(cwd))
    throw new PlanError(`${cwd} exists and was not made for this run, so it is left alone`, IN_THE_WAY);
  const record = join(records, basename(cwd));
  mkdirSync(records, { recursive: true });
  writeFileSync(record, String(process.pid));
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
      drop(root, cwd, record);
    },
  };
};
