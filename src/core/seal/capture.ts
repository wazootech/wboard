import { TransientError } from "@/core/scm/transient.ts";
import { isBinary, modeless } from "@/core/seal/blocks.ts";
import { authoredPathsHash } from "@/core/seal/hash.ts";
import type { Comparison, ScopeSource } from "@/core/seal/source.ts";
import type { CaptureFailure, SealScope } from "@/core/seal/types.ts";
import { patchIdentityOf } from "@/core/verdict/diff-hash.ts";

/** CaptureInput names what to read back: the repository, the run's branch, and its pull request if known. */
export interface CaptureInput {
  repository: string;
  branch: string;
  /** pull is the number the run's `done` link names; it survives a deleted branch. */
  pull?: number;
}

const MAX_FILES = 300;

function scopeOf(input: CaptureInput, part: Partial<SealScope>): SealScope {
  return {
    repository: input.repository,
    branch: input.branch,
    baselineRef: null,
    diffBase: null,
    endRef: null,
    patchIdentity: null,
    authoredPaths: [],
    authoredPathsHash: authoredPathsHash([]),
    attribution: "three_dot_compare",
    observed: "pushed_refs_only",
    status: "ready",
    failure: null,
    ...part,
  };
}

/** Stop carries a failed capture out of the read. */
class Stop extends Error {
  constructor(
    readonly status: "missing" | "error",
    readonly failure: CaptureFailure,
  ) {
    super(failure);
  }
}

/** End is where the run ended: its head commit and, when a pull request names it, the pull's base commit. */
interface End {
  endRef: string;
  baseSha?: string;
}

/** endOf finds the head the run ended at, or null when nothing was pushed. */
async function endOf(source: ScopeSource, input: CaptureInput): Promise<End | null> {
  if (input.pull !== undefined) {
    // A known pull reads only the pull: falling back to the branch could seal a partial read as "nothing pushed".
    const pull = await source.pullHead(input.pull);
    if (!pull) throw new Stop("error", "diff_incomplete");
    if (pull.headRef !== input.branch) throw new Stop("error", "head_mismatch");
    return { endRef: pull.headSha, baseSha: pull.baseSha };
  }
  const head = await source.branchHead(input.branch);
  if (head !== null) return { endRef: head };
  // A 404 also answers a private repository the App cannot see, so it means "nothing pushed" only if the repo reads.
  if ((await source.repo()) === null) throw new Stop("missing", "github_unavailable");
  return null;
}

/**
 * compareOf compares the default branch with the head. After a merge commit the head is an ancestor of the default
 * branch and that comparison is empty, so a known pull is compared from its base commit instead.
 */
async function compareOf(source: ScopeSource, input: CaptureInput, branch: string, end: End): Promise<Comparison> {
  const cmp = await source.compare(branch, end.endRef);
  if (input.pull === undefined || cmp.mergeBase !== end.endRef) return cmp;
  if (end.baseSha === undefined) throw new Stop("error", "diff_incomplete");
  const again = await source.compare(end.baseSha, end.endRef);
  if (again.files.length === 0) throw new Stop("error", "diff_incomplete");
  return again;
}

/** pathsOf lists both sides of a rename or copy, sorted and de-duplicated. */
function pathsOf(files: Comparison["files"]): string[] {
  const all = files.flatMap((f) => (f.previous_filename ? [f.filename, f.previous_filename] : [f.filename]));
  return [...new Set(all)].sort();
}

/** identityOf hashes a complete comparison, or fails closed. */
async function identityOf(source: ScopeSource, cmp: Comparison, endRef: string): Promise<string> {
  // GitHub lists at most 300 files, so a full list may have been cut at the same point as the diff.
  if (cmp.diff === undefined || cmp.files.length !== cmp.expected || cmp.files.length >= MAX_FILES) {
    throw new Stop("error", "diff_incomplete");
  }
  const binaryShas: Record<string, string> = {};
  for (const f of cmp.files) {
    if (f.sha !== null) binaryShas[f.filename] = f.sha;
    else if (isBinary(cmp.diff, f)) throw new Stop("error", "binary_unhashable");
  }
  const moved = modeless(cmp.diff, cmp.files);
  const modes = moved.length > 0 ? await source.headModes(endRef, moved) : {};
  const identity = patchIdentityOf({
    diff: cmp.diff,
    changedFiles: cmp.expected,
    binaryShas,
    maxFiles: MAX_FILES,
    modes,
  });
  if (identity === undefined) throw new Stop("error", "diff_incomplete");
  return identity;
}

/**
 * captureScope reads back what a run pushed and returns it as one SealScope. It never sees the sandbox
 * (`pushed_refs_only`) and fails closed: a partial read is `error` or `missing`, never `ready`. A TransientError from
 * the source gives `missing`; the caller applies the deadline.
 */
export async function captureScope(source: ScopeSource, input: CaptureInput): Promise<SealScope> {
  let part: Partial<SealScope> = {};
  try {
    const end = await endOf(source, input);
    if (end === null) return scopeOf(input, {});
    const { endRef } = end;
    const repo = await source.repo();
    if (!repo) throw new Stop("missing", "github_unavailable");
    const cmp = await compareOf(source, input, repo.defaultBranch, end);
    part = { endRef, diffBase: cmp.mergeBase };
    const patchIdentity = await identityOf(source, cmp, endRef);
    const authoredPaths = pathsOf(cmp.files);
    return scopeOf(input, {
      ...part,
      patchIdentity,
      authoredPaths,
      authoredPathsHash: authoredPathsHash(authoredPaths),
    });
  } catch (error) {
    if (error instanceof Stop) return scopeOf(input, { ...part, status: error.status, failure: error.failure });
    if (error instanceof TransientError) return scopeOf(input, { status: "missing", failure: "github_unavailable" });
    return scopeOf(input, { ...part, status: "error", failure: "diff_incomplete" });
  }
}
