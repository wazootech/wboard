import { spawnSync } from "node:child_process";
import { sha256Hex } from "@/core/log/hash.ts";
import { lf } from "@/factory/limits.ts";
import { splitWorker } from "@/factory/worker-file.ts";
import { type Place, PlanError } from "@/host/plan.ts";
import type { PrepDeps } from "@/host/run-prep.ts";
import type { RoleInstructions } from "@/presence/run-wire.ts";

/** gitShow is the real `show`: the file's text at a commit in a clone, or undefined when git cannot read it. */
export function gitShow(repoDir: string, sha: string, path: string): string | undefined {
  const result = spawnSync("git", ["-C", repoDir, "show", `${sha}:${path}`], { encoding: "utf8", windowsHide: true });
  return result.status === 0 ? result.stdout : undefined;
}

/**
 * roleInstructions reads a role's instructions on the host and checks them, or returns undefined for a run with no
 * role. It fetches the factory commit, reads `workers/<role>/worker.md` from the host's own clone, and compares the
 * hash of the LF-normalised body with the one the server pinned. A missing file, an unknown commit and a different
 * hash each throw a PlanError, so the run fails before it launches and the text is never dropped.
 */
export function roleInstructions(
  wanted: RoleInstructions | undefined,
  place: Pick<Place, "repoDir">,
  deps: Pick<PrepDeps, "exec" | "show">,
): string | undefined {
  if (!wanted) return undefined;
  const { role, commit, hash } = wanted;
  const named = `the role ${role}'s instructions at ${commit.slice(0, 12)}`;
  const git = ["git", "-C", place.repoDir];
  // The commit may already be here; a failed fetch only matters when it is not.
  if (deps.exec([...git, "cat-file", "-e", `${commit}^{commit}`]).code !== 0) {
    deps.exec([...git, "fetch", "origin", commit]);
    if (deps.exec([...git, "cat-file", "-e", `${commit}^{commit}`]).code !== 0)
      throw new PlanError(`the factory commit ${commit.slice(0, 12)} is not in this clone`);
  }
  const raw = deps.show?.(place.repoDir, commit, `workers/${role}/worker.md`);
  if (raw === undefined) throw new PlanError(`${named} are not in this clone`);
  const parts = splitWorker(lf(raw));
  if (!parts) throw new PlanError(`${named} have no frontmatter`);
  if (sha256Hex(parts.body) !== hash) throw new PlanError(`${named} differ from the hash the server pinned`);
  return parts.body;
}
