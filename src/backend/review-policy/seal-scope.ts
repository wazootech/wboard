import { parseTask } from "@/backend/managed-agents-map.ts";
import { readerFor } from "@/backend/review-policy/reader-for.ts";
import { pullIn } from "@/backend/review-policy/pull.ts";
import type { ReviewSettings } from "@/backend/review-policy/reviewer.ts";
import { isFinal } from "@/core/lifecycle.ts";
import type { RunRecord } from "@/core/run.ts";
import { branchFor } from "@/core/task.ts";
import { repoIn } from "@/core/scm/repo-reader.ts";
import { TransientError } from "@/core/scm/transient.ts";
import { captureScope } from "@/core/seal/capture.ts";
import { contentHashOf } from "@/core/seal/hash.ts";
import { CAPTURE_DEADLINE_MS } from "@/core/seal/rollup.ts";
import type { ScopeSource } from "@/core/seal/source.ts";
import type { CheckpointSeal, SealScope } from "@/core/seal/types.ts";
import { lastAttemptId, latestSeal, providerEndOf } from "@/worker/seal-run.ts";

/** isWriteRun is true for a run that ended, has a delegation, is not legacy, and is not a reviewer. */
export function isWriteRun(run: RunRecord): boolean {
  return !!run.delegation && !run.legacy && !run.review && isFinal(run.state) && run.endedAt !== undefined;
}

/** unreadable is a source for a repository the server can get no token for: every read is a transient failure. */
function unreadable(): ScopeSource {
  const fail = async (): Promise<never> => {
    throw new TransientError("no GitHub token");
  };
  return { repo: fail, branchHead: fail, pullHead: fail, compare: fail, headModes: fail };
}

/** scopeFor reads back what the run pushed, or undefined for a task that is no repository issue. */
export async function scopeFor(review: ReviewSettings, run: RunRecord, now: number): Promise<SealScope | undefined> {
  const ref = parseTask(run.task);
  if (!ref) return undefined;
  const repository = `${ref.owner}/${ref.repo}`;
  // A failure to get a token is transient, like any GitHub outage. So is a repository the reader will not name: a throw
  // here would store no seal, and such runs would fill every sweep.
  const source = await readerFor(review, ref.repo)
    .then(async (read) => read.scope(await repoIn(read, repository)))
    .catch(() => unreadable());
  const pull = run.done ? pullIn(run.task, run.done) : undefined;
  const scope = await captureScope(source, { repository, branch: branchFor(run.task), ...(pull && { pull }) });
  const late = now - (run.endedAt ?? now) >= CAPTURE_DEADLINE_MS;
  const checked: SealScope = scope.status === "missing" && late ? { ...scope, status: "error" } : scope;
  // The store refuses an endRef without a patchIdentity, and a failed read has no identity: keep neither half.
  return checked.patchIdentity === null ? { ...checked, endRef: null, diffBase: null } : checked;
}

/** sealOf builds the run's next seal, superseding the latest of `prior`. */
export function sealOf(org: string, run: RunRecord, scope: SealScope, prior: CheckpointSeal[], at: number) {
  const latest = latestSeal(prior);
  // A recapture keeps the repository reference the seal it replaces held for the same repository (#250).
  const held = latest?.scopes.find((s) => s.repository === scope.repository)?.repositoryRef;
  const base: CheckpointSeal = {
    id: `seal_${crypto.randomUUID()}`,
    org,
    delegationId: run.delegation ?? "",
    runId: run.id,
    attemptId: lastAttemptId(run),
    parentSealId: null,
    supersedesSealId: latest?.id ?? null,
    definitionHash: run.definition?.hash ?? null,
    providerEnd: providerEndOf(run),
    scopes: [held === undefined ? scope : { ...scope, repositoryRef: held }],
    noScopeReason: null,
    capturedAt: at,
    contentHash: "",
  };
  return { ...base, contentHash: contentHashOf(base) };
}
