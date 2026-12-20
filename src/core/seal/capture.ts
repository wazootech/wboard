import { TransientError } from "@/core/scm/transient.ts";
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

/** endOf finds the head the run ended at, or null when nothing was pushed. */
async function endOf(source: ScopeSource, input: CaptureInput): Promise<string | null> {
  if (input.pull !== undefined) {
    const pull = await source.pullHead(input.pull);
    if (pull) {
      if (pull.headRef !== input.branch) throw new Stop("error", "head_mismatch");
      return pull.headSha;
    }
  }
  const head = await source.branchHead(input.branch);
  if (head !== null) return head;
  // A 404 also answers a private repository the App cannot see, so it means "nothing pushed" only if the repo reads.
  if ((await source.repo()) === null) throw new Stop("missing", "github_unavailable");
  return null;
}

/** pathsOf lists both sides of a rename or copy, sorted and de-duplicated. */
function pathsOf(files: Comparison["files"]): string[] {
  const all = files.flatMap((f) => (f.previous_filename ? [f.filename, f.previous_filename] : [f.filename]));
  return [...new Set(all)].sort();
}

/** identityOf hashes a complete comparison, or fails closed. */
async function identityOf(source: ScopeSource, cmp: Comparison, endRef: string): Promise<string> {
  if (cmp.diff === undefined || cmp.files.length !== cmp.expected) throw new Stop("error", "diff_incomplete");
  if (cmp.files.some((f) => f.sha === null)) throw new Stop("error", "binary_unhashable");
  const binaryShas: Record<string, string> = {};
  for (const f of cmp.files) if (f.sha !== null) binaryShas[f.filename] = f.sha;
  const moved = cmp.files.filter((f) => f.previous_filename !== undefined).map((f) => f.filename);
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
    const endRef = await endOf(source, input);
    if (endRef === null) return scopeOf(input, {});
    const repo = await source.repo();
    if (!repo) throw new Stop("missing", "github_unavailable");
    const cmp = await source.compare(repo.defaultBranch, endRef);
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
