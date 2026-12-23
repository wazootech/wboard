import { TOO_LARGE, UNSUPPORTED_FILE } from "@/core/scm/host-failures.ts";
import { checkCommit, filteredPaths } from "@/host/deliver-check.ts";
import { FILES_MAX, readWorkFile, statWork } from "@/host/deliver-files.ts";
import type { DeliveryGit } from "@/host/deliver-git.ts";
import { PlanError } from "@/host/plan.ts";

/**
 * Staging a worktree's work on the branch's head (#399), never on the worktree's index, which may already hold what
 * nobody checked. Ignored files stay out, as the repository's `.gitignore` says.
 */

interface Entry {
  mode: string;
  sha: string;
}

const split = (listed: string) => listed.split("\0").filter(Boolean);

/** entriesOf reads `mode [type] sha [number]<tab>path` lines, as git lists a tree or an index. */
function entriesOf(listed: string): Map<string, Entry> {
  return new Map(
    split(listed).map((line) => {
      const tab = line.indexOf("\t");
      const fields = line.slice(0, tab).split(" ");
      const sha = fields.find((field) => field.length >= 40) ?? "";
      return [line.slice(tab + 1), { mode: fields[0] ?? "", sha }];
    }),
  );
}

/**
 * untouched says which of `paths`, all filtered, nobody has written since they were checked out: the worktree's index
 * still holds the head's entry, and the file's times still match it. Their filter cannot run here to compare them.
 */
async function untouched(git: DeliveryGit, head: Map<string, Entry>, paths: string[]): Promise<Set<string>> {
  if (paths.length === 0) return new Set();
  const staged = await git.theirs(["ls-files", "-z", "--stage"]);
  const modified = await git.theirs(["ls-files", "-z", "--modified"]);
  if (staged.code !== 0 || modified.code !== 0) return new Set();
  const index = entriesOf(staged.stdout);
  const written = new Set(split(modified.stdout));
  return new Set(paths.filter((path) => index.get(path)?.sha === head.get(path)?.sha && !written.has(path)));
}

/** hashFile writes a checked file's content as git would add it, and returns its index line. */
async function hashFile(git: DeliveryGit, worktree: string, path: string, was?: Entry, bits?: boolean) {
  const { bytes, executable } = readWorkFile(worktree, path);
  const sha = (await git.run(["hash-object", "-w", "--stdin", `--path=${path}`], bytes)).trim();
  // Where the file system keeps no executable bit, a file keeps the mode it had.
  const mode = bits ? (executable ? "100755" : "100644") : (was?.mode ?? "100644");
  return `${mode} ${sha}\t${path}\0`;
}

/** changes sorts what differs from the head into index lines that remove, and paths to add. */
async function changes(git: DeliveryGit, worktree: string, head: Map<string, Entry>) {
  const list = async (...which: string[]) => split(await git.run(["ls-files", "-z", ...which, "--exclude-standard"]));
  const others = await list("--others");
  const differing = [...new Set(await list("--modified", "--deleted"))];
  const filtered = await filteredPaths(git, [...others, ...differing]);
  const kept = await untouched(
    git,
    head,
    differing.filter((path) => filtered.has(path)),
  );
  const remove: string[] = [];
  const add = [...others];
  for (const path of differing) {
    const found = statWork(worktree, path);
    if (!found || (found.isDirectory() && head.get(path)?.mode !== "160000")) remove.push(path);
    else if (kept.has(path)) continue;
    else add.push(path);
  }
  const refused = add.find((path) => filtered.has(path));
  if (refused) throw new PlanError(`${refused} is filtered, such as by Git LFS`, UNSUPPORTED_FILE);
  if (add.length + remove.length > FILES_MAX)
    throw new PlanError(`${add.length + remove.length} files changed`, TOO_LARGE);
  return { add, remove };
}

/** stageWork writes the tree of the worktree's work on top of `head`, and checks what that tree changes. */
export async function stageWork(git: DeliveryGit, worktree: string, head: string): Promise<string> {
  await git.run(["read-tree", head]);
  const tree = entriesOf(await git.run(["ls-tree", "-r", "-z", "--full-tree", head]));
  const bits = (await git.run(["config", "--type=bool", "--default=true", "core.filemode"])).trim() === "true";
  const { add, remove } = await changes(git, worktree, tree);
  const lines = remove.map((path) => `0 ${"0".repeat(head.length)}\t${path}\0`);
  for (const path of add) lines.push(await hashFile(git, worktree, path, tree.get(path), bits));
  // Removals go first, so a folder can take a file's name, and a file a folder's.
  if (lines.length > 0) await git.run(["update-index", "--add", "--replace", "-z", "--index-info"], lines.join(""));
  const written = (await git.run(["write-tree"])).trim();
  await checkCommit(git, head, written);
  return written;
}
