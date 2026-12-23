import { lstatSync, type Stats } from "node:fs";
import { basename, join } from "node:path";
import { CREDENTIAL_FILE, LINK_IN_WORK, TOO_LARGE, UNSUPPORTED_FILE } from "@/core/scm/host-failures.ts";
import type { DeliveryGit } from "@/host/deliver-git.ts";
import { PlanError } from "@/host/plan.ts";

/**
 * Which of a worktree's files a host commits (#399): what git lists under the repository's `.gitignore`, and nothing
 * that could carry something from outside the worktree or that a push cannot take back.
 */

/** FILE_MAX is the largest file delivered: a larger one is rarely meant, and stays in the history once pushed. */
export const FILE_MAX = 10 * 1024 * 1024;

/** FILES_MAX is the most files one delivery may change. */
export const FILES_MAX = 1000;

// Names that hold secrets by custom. Only a new file is refused: a tracked one is already in the history.
const SECRET =
  /^(\.env(\..*)?|.*\.(pem|key|pfx|p12|jks|keystore)|id_(rsa|dsa|ecdsa|ed25519)|\.netrc|\.git-credentials|credentials\.json|\.dev\.vars)$/i;
const SAMPLE = /\.(example|sample|template|dist)$/i;

const names = (listed: string) => listed.split("\0").filter(Boolean);

/** stat follows no link: each folder above the file must be a real folder, or git would read through it. */
function stat(worktree: string, path: string): Stats | undefined {
  const parts = path.split("/");
  let at = worktree;
  for (const [i, part] of parts.entries()) {
    at = join(at, part);
    const found = lstatSync(at, { throwIfNoEntry: false });
    if (!found) return undefined;
    // Windows junctions report as links too.
    if (found.isSymbolicLink()) throw new PlanError(`${path} is a link, or is reached through one`, LINK_IN_WORK);
    if (i === parts.length - 1) return found;
    if (!found.isDirectory()) return undefined;
  }
  return undefined;
}

function check(worktree: string, path: string, added: boolean): void {
  // A nested repository is listed as a folder, and a submodule is one too.
  const found = path.endsWith("/") ? undefined : stat(worktree, path);
  if (path.endsWith("/") || found?.isDirectory())
    throw new PlanError(`${path} is a repository of its own, or a folder git cannot add`, UNSUPPORTED_FILE);
  if (!found) return;
  if (!found.isFile() || found.nlink > 1) throw new PlanError(`${path} is not a plain file`, LINK_IN_WORK);
  if (found.size > FILE_MAX) throw new PlanError(`${path} is ${found.size} bytes`, TOO_LARGE);
  const name = basename(path);
  if (added && SECRET.test(name) && !SAMPLE.test(name))
    throw new PlanError(`${path} may hold a secret; add it yourself if it does not`, CREDENTIAL_FILE);
}

/** stageWork adds the worktree's changes to the private index, after checking each file. */
export async function stageWork(git: DeliveryGit, worktree: string): Promise<void> {
  const list = async (which: string) => names(await git.run(["ls-files", "-z", which, "--exclude-standard"]));
  const added = await list("--others");
  const changed = [...new Set([...(await list("--modified")), ...(await list("--deleted"))])];
  const all = [...added, ...changed];
  if (all.length > FILES_MAX) throw new PlanError(`${all.length} files changed`, TOO_LARGE);
  if (all.length === 0) return;
  for (const path of added) check(worktree, path, true);
  for (const path of changed) check(worktree, path, false);
  const input = `${all.join("\0")}\0`;
  // A filtered file would be committed unfiltered, such as a large file meant for Git LFS.
  const filters = await git.run(["config", "--name-only", "--list"]);
  const attrs = names(await git.run(["check-attr", "-z", "--stdin", "filter"], input));
  for (let i = 0; i < attrs.length; i += 3) {
    const [path, , value] = attrs.slice(i, i + 3);
    if (filters.includes(`filter.${value}.`)) throw new PlanError(`${path} uses the filter ${value}`, UNSUPPORTED_FILE);
  }
  await git.run(["update-index", "--add", "--remove", "-z", "--stdin"], input);
  // Again, so a link made while git read the files does not pass unseen.
  for (const path of all) if (!path.endsWith("/")) stat(worktree, path);
}
