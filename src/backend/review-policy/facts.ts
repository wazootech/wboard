import { parseTask, type TaskRef } from "@/backend/managed-agents-map.ts";
import type { CheckState } from "@/backend/review-policy/ci.ts";
import { factsFrom } from "@/backend/review-policy/facts-from.ts";
import { MAX_PATHS, type PullFacts } from "@/backend/review-policy/gate.ts";
import { modeless, modeProblem } from "@/backend/review-policy/modes.ts";
import { type GitHubRead, githubGet, pullIn } from "@/backend/review-policy/pull.ts";
import type { ReviewRecord } from "@/backend/review-policy/record.ts";
import { absentOf } from "@/core/scm/fact.ts";
import { ownChange } from "@/core/scm/own-change.ts";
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

const FILES_PAGE = 100;
const JSON_TYPE = "application/vnd.github+json";

interface FileJson {
  filename?: unknown;
  previous_filename?: unknown;
}

/** listPaths lists every path the pull request touches: both sides of a rename or a copy. */
async function listPaths(read: GitHubRead, ref: TaskRef, pull: number, count: number): Promise<string[]> {
  const paths: string[] = [];
  let files = 0;
  for (let page = 1; files < count; page++) {
    const path = `/pulls/${pull}/files?per_page=${FILES_PAGE}&page=${page}`;
    const batch: unknown = await (await githubGet(read, ref, path, JSON_TYPE)).json();
    if (!Array.isArray(batch) || batch.length === 0) break;
    for (const file of batch as FileJson[]) {
      if (typeof file.filename !== "string") throw new Error("GitHub listed a file without a name");
      paths.push(file.filename);
      if (typeof file.previous_filename === "string") paths.push(file.previous_filename);
      files++;
    }
  }
  if (files !== count) throw new Error("GitHub did not list every changed file");
  return paths;
}

interface TreeJson {
  tree?: { path?: unknown; mode?: unknown }[];
  truncated?: unknown;
}

/**
 * headModes reads the modes of the paths a pure rename or copy moves to, from the head tree, since its diff header
 * gives none. It reads nothing when every header has a mode, and gives no modes when the read fails or the tree is cut
 * short, so those paths stay unknown.
 */
async function headModes(read: GitHubRead, ref: TaskRef, head: string, diff: string): Promise<Record<string, string>> {
  const wanted = new Set(modeless(diff).flatMap((file) => (file.renamedTo === undefined ? [] : [file.renamedTo])));
  const modes: Record<string, string> = {};
  if (wanted.size === 0) return modes;
  try {
    const json = (await (await githubGet(read, ref, `/git/trees/${head}?recursive=1`, JSON_TYPE)).json()) as TreeJson;
    if (json.truncated !== false || !Array.isArray(json.tree)) return modes;
    for (const entry of json.tree)
      if (typeof entry.path === "string" && typeof entry.mode === "string" && wanted.has(entry.path))
        modes[entry.path] = entry.mode;
  } catch {
    return {};
  }
  return modes;
}

/**
 * readFacts reads a reviewed pull request's facts: it must still be the writer's own, open, aimed at the default
 * branch, and at the head the reviewer read. It lists every changed path, both sides of a rename, reports a symlink, a
 * submodule or a file of unknown mode as a merge blocker, and refuses more than MAX_PATHS files, well under the API's 3,000-file cap. A
 * merge is assumed to deploy, since wboard cannot tell that it does not.
 */
export async function readFacts(read: GitHubRead, task: string, review: ReviewRecord): Promise<ReviewFacts> {
  const ref = parseTask(task);
  const pull = pullIn(task, review.pullRequest);
  if (!ref || pull === undefined) throw new Error("the pull request is not in the task's repository");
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
  const [paths, diff, checks] = await Promise.all([
    listPaths(read, ref, pull, count),
    githubGet(read, ref, `/compare/${view.pin.base.id}...${head.id}`, diffType).then((r) => r.text()),
    checker.readChecks(head, view.target),
  ]);
  const modes = modeProblem(diff, count, await headModes(read, ref, head.id, diff));
  const versionBump = paths.some((path) => VERSION_FILES.includes(path.split("/").at(-1) ?? ""));
  const passed = checks.state === "present" && checks.value === "passed";
  const required = passed ? await checker.readRequiredChecks(change) : absentOf<number>("not read");
  const patch = { paths, versionBump, ...(modes === undefined ? {} : { modeProblem: modes }) };
  return factsFrom(view, review, patch, checks, required);
}
