import { COMMIT_FAILED } from "@/core/scm/host-failures.ts";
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
  return { skipped, kept: new Set(kept.map(([path]) => path)) };
}
