import { COMMIT_FAILED, CREDENTIAL_FILE, LINK_IN_WORK, TOO_LARGE, UNSUPPORTED_FILE } from "@/core/scm/host-failures.ts";
import { checkName, FILE_MAX, isSecret } from "@/host/deliver-files.ts";
import type { DeliveryGit } from "@/host/deliver-git.ts";
import { PlanError } from "@/host/plan.ts";

/** The check of what a commit really holds (#399), whoever staged it. */

/** Changed is one path that differs between two trees. */
export interface Changed {
  path: string;
  status: string;
  mode: string;
  sha: string;
}

/** changedIn lists what `to` holds differently from `from`. */
export async function changedIn(git: DeliveryGit, from: string, to: string): Promise<Changed[]> {
  const parts = (await git.run(["diff-tree", "-r", "-z", "--no-renames", "--no-commit-id", from, to])).split("\0");
  const found: Changed[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [, mode = "", , sha = "", status = ""] = (parts[i] ?? "").split(" ");
    found.push({ path: parts[i + 1] ?? "", status, mode, sha });
  }
  return found;
}

/** filteredPaths are the paths git would filter by the worktree's attributes, or with `cached` by the index's. */
export async function filteredPaths(git: DeliveryGit, paths: string[]): Promise<Set<string>> {
  const found = new Set<string>();
  if (paths.length === 0) return found;
  const input = `${paths.join("\0")}\0`;
  for (const where of [[], ["--cached"]]) {
    const parts = (await git.run(["check-attr", ...where, "-z", "--stdin", "filter"], input)).split("\0");
    for (let i = 0; i + 2 < parts.length; i += 3) {
      // Whatever the settings here say: the repository's own filter, such as one that encrypts, is not read.
      if (parts[i + 2] !== "unspecified" && parts[i + 2] !== "unset") found.add(parts[i] ?? "");
    }
  }
  return found;
}

async function checkSizes(git: DeliveryGit, files: Changed[]): Promise<void> {
  const input = files.map((file) => `${file.sha}\n`).join("");
  const sizes = (await git.run(["cat-file", "--batch-check=%(objectsize)"], input)).split("\n");
  const large = files.find((_, i) => !(Number(sizes[i]) <= FILE_MAX));
  if (large) throw new PlanError(`${large.path} is larger than ${FILE_MAX} bytes`, TOO_LARGE);
}

/**
 * checkCommit refuses what a commit of `to` on top of `from` would hold that a host does not push. A merge's other
 * parents are `others`: only what differs from every parent is the merge's own.
 */
export async function checkCommit(git: DeliveryGit, from: string, to: string, others: string[] = []): Promise<void> {
  let changed = await changedIn(git, from, to);
  for (const other of others) {
    const also = new Map((await changedIn(git, other, to)).map((file) => [file.path, file.status]));
    // New only when no parent had it.
    changed = changed.flatMap((file) =>
      also.has(file.path) ? [{ ...file, status: also.get(file.path) === "A" ? file.status : "M" }] : [],
    );
  }
  const files = changed.filter((file) => file.status !== "D");
  for (const { path, status, mode } of files) {
    checkName(path);
    if (mode === "120000") throw new PlanError(`${path} is a link`, LINK_IN_WORK);
    if (mode !== "100644" && mode !== "100755") throw new PlanError(`${path} is a repository`, UNSUPPORTED_FILE);
    // A tracked file is already in the history, so only a new one is refused.
    if (status === "A" && isSecret(path))
      throw new PlanError(`${path} may hold a secret; add it yourself if it does not`, CREDENTIAL_FILE);
  }
  if (files.length === 0) return;
  await checkSizes(git, files);
  const [filtered] = await filteredPaths(
    git,
    files.map((file) => file.path),
  );
  if (filtered !== undefined) throw new PlanError(`${filtered} is filtered, such as by Git LFS`, UNSUPPORTED_FILE);
}

/**
 * checkUnpushed checks each commit that a push of `head` would add to the remote, so an earlier one that nobody pushed
 * is held to the same rules. A file that only a later commit removed still counts: it would be in the history.
 */
export async function checkUnpushed(git: DeliveryGit, head: string, there: string): Promise<void> {
  const known = there ? [there] : [];
  // Only what the remote pushed to is known to hold: another remote may be private.
  const ran = await git.repo([
    "rev-list",
    "--parents",
    "--ignore-missing",
    head,
    "--not",
    "--remotes=origin",
    ...known,
  ]);
  if (ran.code !== 0) throw new PlanError(`could not list what is not pushed: ${ran.stderr.trim()}`, COMMIT_FAILED);
  for (const line of ran.stdout.split("\n").filter(Boolean)) {
    const [commit = "", parent, ...others] = line.split(" ");
    const from = parent ?? (await git.run(["hash-object", "-t", "tree", "--stdin"], "")).trim();
    await checkCommit(git, from, commit, others);
  }
}
