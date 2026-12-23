import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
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
export type Checkout = (repoDir: string, cwd: string, sha: string) => ReviewCheckout;

/** live holds the folders of the reviews in progress, which a cleanup leaves alone. */
const live = new Set<string>();

/** MARKER is the file in a clone's `.git` that says wboard made the folder. */
const MARKER = "wboard-review-clone";

// A record is a file named as its clone's folder, holding the process ID of the host that made the folder.
function drop(cwd: string, record: string): void {
  const gone = { recursive: true, force: true };
  // `.git` and then its marker go last, so a clone that is only partly removed is still recognized later. A link in
  // either place is never followed.
  const order = [
    [cwd, ".git"],
    [join(cwd, ".git"), MARKER],
  ] as const;
  for (const [folder, last] of order) {
    if (!lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) continue;
    for (const name of readdirSync(folder)) if (name !== last) rmSync(join(folder, name), gone);
  }
  rmSync(cwd, gone);
  rmSync(record, { force: true });
}

/**
 * ended says whether a record is for a clone of a run that has ended, and the folder is one wboard may delete: a
 * review clone's name, and its marker or nothing in it, since a record can be planted. When in doubt, such as a
 * process ID that runs again as something else, it says no.
 */
function ended(cwd: string, record: string): boolean {
  const owner = Number(readFileSync(record, "utf8"));
  if (!/-review-[\w-]+$/.test(cwd) || !(owner > 0)) return false;
  if (owner === process.pid ? live.has(cwd) : alive(owner)) return false;
  return !existsSync(cwd) || existsSync(join(cwd, ".git", MARKER)) || readdirSync(cwd).length === 0;
}

/** removeEnded deletes, best effort, the clones in `folder` that wboard made for runs that have ended. */
function removeEnded(records: string, folder: string): void {
  for (const name of existsSync(records) ? readdirSync(records) : []) {
    const cwd = join(folder, name);
    const record = join(records, name);
    try {
      if (ended(cwd, record)) drop(cwd, record);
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
export const reviewClone: Checkout = (repoDir, cwd, sha) => {
  const commonDir = join(repoDir, ".git");
  const records = join(commonDir, "wboard", "reviews");
  removeEnded(records, dirname(cwd));
  if (existsSync(cwd)) throw new PlanError(`${cwd} exists and was not made for this run, so it is left alone`);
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
      drop(cwd, record);
    },
  };
};
