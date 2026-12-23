import { COMMIT_FAILED, HIDDEN_CHANGE, HIDDEN_FILE } from "@/core/scm/host-failures.ts";
import { statWork } from "@/host/deliver-files.ts";
import type { DeliveryGit } from "@/host/deliver-git.ts";
import { PlanError } from "@/host/plan.ts";

/** What the worktree's own index says about its files (#399): which to leave alone. Its contents are never used. */

/** Entry is a file as a tree or an index holds it. */
export interface Entry {
  mode: string;
  sha: string;
}

/** split reads a NUL-ended list, as git prints with `-z`. */
export const split = (listed: string): string[] => listed.split("\0").filter(Boolean);

/** entriesOf reads `mode [type] sha [number]<tab>path` lines, as git lists a tree or an index. */
export function entriesOf(listed: string): Map<string, Entry> {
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
 * theirIndex says which paths the worktree is told to leave alone, as a sparse checkout does, and which nobody has
 * written since they were checked out: the index still holds the head's entry, and the file still matches it. It
 * throws when the index cannot be read, since what it leaves out would then be delivered as deleted.
 */
export async function theirIndex(git: DeliveryGit, head: Map<string, Entry>) {
  const staged = await git.theirs(["ls-files", "-z", "-t", "--stage"]);
  const modified = await git.theirs(["ls-files", "-z", "--modified"]);
  const lines = split(staged.stdout);
  if (staged.code !== 0 || modified.code !== 0 || (head.size > 0 && lines.length === 0))
    throw new PlanError(`could not read the worktree's index: ${staged.stderr}${modified.stderr}`, COMMIT_FAILED);
  // Each line is a letter for the file's state, `S` for one left alone, then the entry as git lists it.
  const skipped = lines.filter((line) => line.startsWith("S ")).map((line) => line.slice(line.indexOf("\t") + 1));
  const index = entriesOf(lines.map((line) => `${line.slice(2)}\0`).join(""));
  const written = new Set(split(modified.stdout));
  const kept = [...index].filter(([path, { sha }]) => head.get(path)?.sha === sha && !written.has(path));
  return { skipped, index, kept: new Set(kept.map(([path]) => path)) };
}

const RECORDED = /([^\0]*)\0 {2}ctime: \S+\n {2}mtime: (\d+):(\d+)\n.*\n.*\n {2}size: (\d+)\tflags: \w+\n/g;

/**
 * asCheckedOut says which of `paths` still have the size and the time, to the nanosecond, that the index recorded for
 * the head's entry. It is for filtered files: a filter such as Git LFS cannot run here, and git compares contents
 * when a file was checked out in the same second as the index was written, which then always differ.
 */
export async function asCheckedOut(
  git: DeliveryGit,
  worktree: string,
  index: Map<string, Entry>,
  head: Map<string, Entry>,
  paths: string[],
): Promise<Set<string>> {
  if (paths.length === 0) return new Set();
  const listed = await git.theirs(["ls-files", "-z", "--debug"]);
  const recorded = new Map([...listed.stdout.matchAll(RECORDED)].map(([, path = "", ...stat]) => [path, stat]));
  return new Set(
    paths.filter((path) => {
      const now = statWork(worktree, path);
      const [seconds = "", nanos = "", size = ""] = recorded.get(path) ?? [];
      if (!now || !seconds || index.get(path)?.sha !== head.get(path)?.sha) return false;
      return now.size === BigInt(size) && now.mtimeNs === BigInt(seconds) * 1_000_000_000n + BigInt(nanos);
    }),
  );
}

/** hiddenSaid names the file where the board can show its path, the end of it where that is long. */
export function hiddenSaid(path: string): string {
  // The server shows only these characters, so that no other text gets onto the board.
  if (!/^[\w.()[\]+/-]+$/.test(path)) return HIDDEN_FILE;
  const named = path.length > 90 ? `…${path.slice(-89)}` : path;
  return `${named} ${HIDDEN_CHANGE}`;
}

/**
 * refuseHidden refuses a file that is there, is to be left alone and is not as the head has it, as git would compare
 * them: it would be left out without a word. It reads the delivery's own index, so it runs before that index is told
 * to leave any file alone.
 */
export async function refuseHidden(
  git: DeliveryGit,
  worktree: string,
  index: Map<string, Entry>,
  head: Map<string, Entry>,
  skipped: string[],
): Promise<void> {
  const present = skipped.filter((path) => statWork(worktree, path));
  if (present.length === 0) return;
  const differs = new Set(split(await git.run(["ls-files", "-z", "--modified"])));
  // A filtered file cannot be compared by content here.
  const same = await asCheckedOut(git, worktree, index, head, present);
  const changed = present.find((path) => (!head.has(path) || differs.has(path)) && !same.has(path));
  if (changed !== undefined) throw new PlanError(`${changed} is changed and skip-worktree`, hiddenSaid(changed));
}
