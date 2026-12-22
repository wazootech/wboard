import { parseTask } from "@/backend/managed-agents-map.ts";
import type { CheckState } from "@/core/scm/check-state.ts";
import { ciOf, factsFrom } from "@/backend/review-policy/facts-from.ts";
import { binaryShasOf } from "@/backend/review-policy/binary-shas.ts";
import { headModes, readFiles } from "@/github/files.ts";
import { MAX_PATHS, type PullFacts } from "@/backend/review-policy/gate.ts";
import { modeProblem } from "@/backend/review-policy/modes.ts";
import { type GitHubRead, githubGet } from "@/github/rest.ts";
import { pullIn } from "@/backend/review-policy/pull.ts";
import type { ReviewRecord } from "@/backend/review-policy/record.ts";
import { absentOf } from "@/core/scm/fact.ts";
import { ownChange } from "@/core/scm/own-change.ts";
import { isTransient, TransientError } from "@/core/scm/transient.ts";
import { patchIdentityOf } from "@/core/verdict/diff-hash.ts";
import { type SyncFile, syncHashOf } from "@/core/verdict/sync-hash.ts";
import { githubChecksReader } from "@/github/checks.ts";
import { fixedDirectory } from "@/github/directory.ts";
import { githubReviewReader } from "@/github/review-read.ts";

/**
 * The facts the gate decides on (#158), read fresh from GitHub when a verdict comes back, never from what the reviewer
 * was shown. readFacts throws when it cannot read them in full, and the caller sends the pull request to a person.
 */

/**
 * ReviewFacts is a pull request's facts for the gate, its CI state, and whether GitHub has worked out if it can
 * merge, so a caller can wait for either before it merges.
 */
export interface ReviewFacts extends PullFacts {
  ci: CheckState;
  mergeKnown: boolean;
  /** patchIdentity is the live patch identity of the pull request; absent when it could not be computed (#321). */
  patchIdentity?: string;
  /** syncHash is the live hash of the changed files and their blob shas; absent when it could not be computed. */
  syncHash?: string;
  /** files is each changed file's blob sha at `head`, for staleness. */
  files: SyncFile[];
  /** baseRef is the branch the pull request merges into, and baseSha its `base.sha`. */
  baseRef: string;
  baseSha: string;
  /** reviewedCi is CI at the reviewed commit, read only when the head has moved off it: the record states that. */
  reviewedCi?: CheckState;
}

/**
 * VERSION_FILES are the manifests whose change may bump a published version. Changing any of them counts as a bump,
 * since wboard does not read what changed inside.
 */
export const VERSION_FILES: readonly string[] = [
  "package.json",
  "jsr.json",
  "deno.json",
  "deno.jsonc",
  "pyproject.toml",
  "setup.py",
  "setup.cfg",
  "Cargo.toml",
  "VERSION",
];

/**
 * readFacts reads a reviewed pull request's facts: it must still be the writer's own, open, aimed at the default
 * branch. `head` is the live one, which may not be the one reviewed: the caller decides whether the review still covers
 * it, and pins a merge to it. The files, the diff and the checks are read at that commit, and the pull request is read
 * again after them: a push in between is a TransientError. It lists every changed path, both sides of a rename, reports a symlink, a
 * submodule or a file of unknown mode as a merge blocker, and refuses more than MAX_PATHS files, well under the API's 3,000-file cap. A
 * merge is assumed to deploy, since wboard cannot tell that it does not.
 */
export async function readFacts(read: GitHubRead, task: string, review: ReviewRecord): Promise<ReviewFacts> {
  const ref = parseTask(task);
  const pull = pullIn(task, review.pullRequest);
  if (!ref || pull === undefined) throw new Error("the pull request is not in the work item's repository");
  const directory = fixedDirectory(`${ref.owner}/${ref.repo}`);
  const change = { repo: directory.ref, id: String(pull) };
  const deps = { ...read, directory };
  const checker = githubChecksReader(deps);
  const view = await githubReviewReader(deps).readChange(change);
  ownChange(view, task);
  const head = view.pin.head;
  if (!review.head) throw new Error("the reviewed head commit is unknown");
  const count = view.changedCount.state === "present" ? view.changedCount.value : undefined;
  if (count === undefined || !Number.isInteger(count) || count < 1) throw new Error("GitHub gave no count of files");
  if (count > MAX_PATHS) throw new Error(`the pull request changes more than ${MAX_PATHS} files`);
  const diffType = "application/vnd.github.diff";
  const [{ paths, files }, diff, checks] = await Promise.all([
    readFiles(read, ref, view.pin.base.id, head.id, count),
    githubGet(read, ref, `/compare/${view.pin.base.id}...${head.id}`, diffType).then((r) => r.text()),
    checker.readChecks(head, view.target),
  ]);
  const after = await githubReviewReader(deps).readChange(change);
  ownChange(after, task);
  if (after.pin.head.id !== head.id) throw new TransientError("the pull request changed while it was read");
  const reviewedCi =
    head.id === review.head
      ? undefined
      : await checker
          .readChecks({ repo: head.repo, id: review.head }, view.target)
          .then(ciOf)
          .catch((error: unknown) => {
            // Unknown checks leave the record without CI; a failure worth retrying is waited for instead.
            if (!isTransient(error)) return undefined;
            const commit = review.head?.slice(0, 7);
            throw new TransientError(`CI of the reviewed commit ${commit} could not be read`, { cause: error });
          });
  const treeModes = await headModes(read, ref, head.id, diff);
  const modes = modeProblem(diff, count, treeModes);
  const versionBump = paths.some((path) => VERSION_FILES.includes(path.split("/").at(-1) ?? ""));
  const passed = checks.state === "present" && checks.value === "passed";
  const required = passed ? await checker.readRequiredChecks(change) : absentOf<number>("not read");
  const patch = { paths, versionBump, ...(modes === undefined ? {} : { modeProblem: modes }) };
  const facts: ReviewFacts = {
    ...factsFrom(view, review, patch, checks, required),
    files,
    baseRef: view.target,
    baseSha: view.pin.base.id,
    ...(reviewedCi && { reviewedCi }),
  };
  try {
    const input = { diff, changedFiles: count, maxFiles: MAX_PATHS, binaryShas: binaryShasOf(files), modes: treeModes };
    const patchIdentity = patchIdentityOf(input);
    return { ...facts, ...(patchIdentity && { patchIdentity }), syncHash: syncHashOf(files) };
  } catch (error) {
    console.warn("wboard identity:", task, pull, error instanceof Error ? error.name : "failed");
    return facts;
  }
}
