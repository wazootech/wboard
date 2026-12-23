import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { COMMIT_FAILED, TOO_LARGE, UNSUPPORTED_FILE } from "@/core/scm/host-failures.ts";
import { checkCommit, filteredPaths } from "@/host/deliver-check.ts";
import { FILES_MAX, readWorkFile, statWork } from "@/host/deliver-files.ts";
import type { DeliveryGit } from "@/host/deliver-git.ts";
import { asCheckedOut, type Entry, entriesOf, refuseHidden, split, theirIndex } from "@/host/deliver-index.ts";
import { PlanError } from "@/host/plan.ts";

/**
 * Staging a worktree's work on the branch's head (#399), never on the worktree's index, which may already hold what
 * nobody checked. Ignored files stay out, as the repository's `.gitignore` says.
 */

const nul = (paths: string[]) => paths.map((path) => `${path}\0`).join("");

/** changes sorts what differs from the head into paths to remove and paths to add. */
async function changes(git: DeliveryGit, worktree: string, head: Map<string, Entry>) {
  const { skipped, index, kept } = await theirIndex(git, head);
  await refuseHidden(git, worktree, index, head, skipped);
  // Git then treats them as the worktree's own git does: not looked for, so not missing either.
  const known = skipped.filter((path) => head.has(path));
  if (known.length > 0) await git.run(["update-index", "--skip-worktree", "-z", "--stdin"], nul(known));
  const list = async (...which: string[]) => split(await git.run(["ls-files", "-z", ...which, "--exclude-standard"]));
  const left = new Set(skipped);
  const others = (await list("--others")).filter((path) => !left.has(path));
  const unkept = [...new Set(await list("--modified", "--deleted"))].filter((path) => !kept.has(path));
  const filtered = await filteredPaths(git, [...others, ...unkept]);
  const marked = unkept.filter((path) => filtered.has(path));
  const same = await asCheckedOut(git, worktree, index, head, marked);
  const differing = unkept.filter((path) => !same.has(path));
  const remove: string[] = [];
  const add = [...others];
  for (const path of differing) {
    const found = statWork(worktree, path);
    if (!found || (found.isDirectory() && head.get(path)?.mode !== "160000")) remove.push(path);
    else add.push(path);
  }
  const refused = add.find((path) => filtered.has(path));
  if (refused) throw new PlanError(`${refused} is filtered, such as by Git LFS`, UNSUPPORTED_FILE);
  if (add.length + remove.length > FILES_MAX)
    throw new PlanError(`${add.length + remove.length} files changed`, TOO_LARGE);
  return { add, remove, skipped: known };
}

/**
 * addFiles has git add each path as `git add` would, line endings included, but from a folder of the delivery's own
 * that holds what was read through a checked handle, so nothing can be swapped under git.
 */
async function addFiles(git: DeliveryGit, worktree: string, head: Map<string, Entry>, add: string[]): Promise<void> {
  if (add.length === 0) return;
  const copies = join((await git.run(["rev-parse", "--absolute-git-dir"])).trim(), "..", "work");
  // Attributes decide how the others are read; where the worktree has none, git reads the index's.
  const rules = [...head.keys(), ...add].filter((path) => /(^|\/)\.gitattributes$/.test(path));
  const written = new Set([...add, ...rules.filter((path) => statWork(worktree, path)?.isFile())]);
  try {
    for (const path of written) {
      const { bytes, executable } = readWorkFile(worktree, path);
      const copy = join(copies, path);
      mkdirSync(dirname(copy), { recursive: true });
      writeFileSync(copy, bytes);
      chmodSync(copy, executable ? 0o755 : 0o644);
    }
    await git.run([`--work-tree=${copies}`, "update-index", "--add", "--replace", "-z", "--stdin"], nul(add));
  } finally {
    rmSync(copies, { recursive: true, force: true });
  }
}

/** stageWork writes the tree of the worktree's work on top of `head`, and checks what that tree changes. */
export async function stageWork(git: DeliveryGit, worktree: string, head: string): Promise<string> {
  await git.run(["read-tree", head]);
  const listed = async (tree: string) => entriesOf(await git.run(["ls-tree", "-r", "-z", "--full-tree", tree]));
  const tree = await listed(head);
  const { add, remove, skipped } = await changes(git, worktree, tree);
  // Removals go first, so a folder can take a file's name, and a file a folder's.
  if (remove.length > 0) await git.run(["update-index", "--force-remove", "-z", "--stdin"], nul(remove));
  await addFiles(git, worktree, tree, add);
  const written = (await git.run(["write-tree"])).trim();
  const after = await listed(written);
  // A new file or folder can take the place of one that is to be left alone.
  const lost = skipped.find((path) => after.get(path)?.sha !== tree.get(path)?.sha);
  if (lost) throw new PlanError(`${lost} is left out of this worktree, and new work takes its place`, COMMIT_FAILED);
  await checkCommit(git, head, written);
  return written;
}
