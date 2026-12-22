import type { TaskRef } from "@/backend/managed-agents-map.ts";
import { readChecks } from "@/backend/review-policy/ci.ts";
import { ChecksUnreadable, type CheckState } from "@/core/scm/check-state.ts";
import { type GitHubRead, githubGet } from "@/backend/review-policy/pull.ts";
import { readRequired } from "@/backend/review-policy/required-checks.ts";
import type { RepoDirectory } from "@/core/scm/directory.ts";
import { absentOf, type Fact, presentOf, unknownOf } from "@/core/scm/fact.ts";
import type { SourceReader } from "@/core/scm/provider.ts";
import { isTransient, TransientError } from "@/core/scm/transient.ts";
import type { RepoRef } from "@/core/scm/types.ts";
import type { CheckResult } from "@/core/scm/view.ts";

/** ChecksReader is the part of a provider's read side that reads checks. */
export type ChecksReader = Pick<SourceReader, "readChecks" | "readRequiredChecks">;

/** ChecksDeps are what reading checks needs: a read-only token or none, a transport, a directory. */
export interface ChecksDeps extends GitHubRead {
  directory: RepoDirectory;
}

/** CHECK_STATES maps GitHub's check states to facts: unavailable (cancelled, or none) is absent, not a failure. */
export const CHECK_STATES: Record<CheckState, Fact<CheckResult>> = {
  green: presentOf("passed"),
  pending: presentOf("pending"),
  red: presentOf("failed"),
  unavailable: absentOf("no checks, or all cancelled"),
};

/**
 * unreadable makes an unreadable answer unknown, and throws a failure worth retrying as a TransientError, so a caller
 * waits for it rather than reading it as an answer.
 */
function unreadable<T>(error: unknown): Fact<T> {
  if (error instanceof ChecksUnreadable) return unknownOf(error.message);
  if (error instanceof TransientError) throw error;
  if (isTransient(error)) {
    throw new TransientError(error instanceof Error ? error.message : "GitHub failed", { cause: error });
  }
  return unknownOf(error instanceof Error ? error.message : "checks could not be read");
}

/** BaseJson is the part of a pull request answer that names the branch it merges into. */
interface BaseJson {
  base?: { ref?: unknown };
}

/** githubChecksReader reads a revision's checks and its target's required checks with GET requests only. */
export function githubChecksReader(deps: ChecksDeps): ChecksReader {
  const refOf = (repo: RepoRef): TaskRef => {
    const [owner, name] = (deps.directory.locatorOf(repo) ?? "").split("/");
    if (!owner || !name) throw new Error("the repository is not known to this directory");
    return { owner, repo: name, number: 0 };
  };
  return {
    readChecks: async (revision, target) =>
      readChecks(deps, refOf(revision.repo), revision.id, target ?? undefined).then(
        (read) => CHECK_STATES[read.state],
        (error: unknown) => unreadable<CheckResult>(error),
      ),
    readRequiredChecks: async (change) => {
      const ref = refOf(change.repo);
      try {
        const response = await githubGet(deps, ref, `/pulls/${change.id}`, "application/vnd.github+json");
        const base = ((await response.json()) as BaseJson | null)?.base?.ref;
        if (typeof base !== "string") return unknownOf("the pull request has no base branch");
        return presentOf((await readRequired(deps, ref, base)).length);
      } catch (error) {
        return unreadable<number>(error);
      }
    },
  };
}
