import { parseTask } from "@/backend/managed-agents-map.ts";
import type { CheckState } from "@/backend/review-policy/ci.ts";
import { factsFrom } from "@/backend/review-policy/facts-from.ts";
import { binaryShasOf, headModes, readFiles } from "@/backend/review-policy/files.ts";
import { MAX_PATHS, type PullFacts } from "@/backend/review-policy/gate.ts";
import { modeProblem } from "@/backend/review-policy/modes.ts";
import { type GitHubRead, githubGet, pullIn } from "@/backend/review-policy/pull.ts";
import type { ReviewRecord } from "@/backend/review-policy/record.ts";
import { absentOf } from "@/core/scm/fact.ts";
import { ownChange } from "@/core/scm/own-change.ts";
import { patchIdentityOf } from "@/core/verdict/diff-hash.ts";
import { syncHashOf } from "@/core/verdict/sync-hash.ts";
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
  /** patchIdentity is the live patch identity of the pull request; absent when it could not be computed. Shadow (#321). */
  patchIdentity?: string;
  /** syncHash is the live hash of the changed files and their blob shas; absent when it could not be computed. Shadow. */
  syncHash?: string;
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
 * branch, and at the head the reviewer read. It lists every changed path, both sides of a rename, reports a symlink, a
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
  if (!review.head || head.id !== review.head) throw new Error("the pull request changed after its review");
  const count = view.changedCount.state === "present" ? view.changedCount.value : undefined;
  if (count === undefined || !Number.isInteger(count) || count < 1) throw new Error("GitHub gave no count of files");
  if (count > MAX_PATHS) throw new Error(`the pull request changes more than ${MAX_PATHS} files`);
  const diffType = "application/vnd.github.diff";
  const [{ paths, files }, diff, checks] = await Promise.all([
    readFiles(read, ref, pull, count),
    githubGet(read, ref, `/compare/${view.pin.base.id}...${head.id}`, diffType).then((r) => r.text()),
    checker.readChecks(head, view.target),
  ]);
  const treeModes = await headModes(read, ref, head.id, diff);
  const modes = modeProblem(diff, count, treeModes);
  const versionBump = paths.some((path) => VERSION_FILES.includes(path.split("/").at(-1) ?? ""));
  const passed = checks.state === "present" && checks.value === "passed";
  const required = passed ? await checker.readRequiredChecks(change) : absentOf<number>("not read");
  const patch = { paths, versionBump, ...(modes === undefined ? {} : { modeProblem: modes }) };
  const facts = factsFrom(view, review, patch, checks, required);
  try {
    const input = { diff, changedFiles: count, maxFiles: MAX_PATHS, binaryShas: binaryShasOf(files), modes: treeModes };
    const patchIdentity = patchIdentityOf(input);
    return { ...facts, ...(patchIdentity && { patchIdentity }), syncHash: syncHashOf(files) };
  } catch (error) {
    console.warn("wboard identity:", task, pull, error instanceof Error ? error.name : "failed");
    return facts;
  }
}
