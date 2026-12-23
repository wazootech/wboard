import type { ReviewFacts } from "@/backend/review-policy/facts.ts";
import type { RunRecord } from "@/core/run.ts";
import type { CheckState } from "@/core/scm/check-state.ts";
import { CHECKS_NAME } from "@/core/verdict/reviewer-status.ts";
import { verdictContentHash } from "@/core/verdict/hash.ts";
import type { VerdictId } from "@/core/verdict/ids.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import type { SyncDeps } from "@/worker/cloud-sync.ts";
import type { Reading } from "@/worker/review-seals.ts";
import { settleRecord } from "@/worker/verdict-retry.ts";

/**
 * A passed review whose checks are cancelled or unavailable waits for them (#140). The gate records that it waits,
 * naming the verdict, and the decision it takes later supersedes it.
 */

/** WORST orders check states: a decision states the worst of the live head's and the reviewed commit's. */
const WORST: CheckState[] = ["red", "unavailable", "pending", "green"];

/** checksState is how the checks a merge needs stand: unavailable when the pull request could not be read. */
export function checksState(reading: Reading): CheckState {
  if ("error" in reading) return "unavailable";
  const { ci, reviewedCi } = reading.facts;
  return WORST.find((state) => state === ci || state === reviewedCi) ?? "unavailable";
}

/** standingFor is this run's verdict record that nothing supersedes. */
async function standingFor(deps: SyncDeps, reviewer: RunRecord): Promise<VerdictRecord | undefined> {
  const all = (await deps.internal.verdicts?.(reviewer.task)) ?? [];
  const replaced = new Set(all.map((v) => v.supersedes));
  return all.find((v) => v.verifier.runId === reviewer.id && !replaced.has(v.id));
}

/**
 * noteWaiting records that a passed review waits for checks, once per verdict and head: the registry drops a repeat,
 * so overlapping sweeps add nothing. It records nothing until the verdict it waits to act on is saved.
 */
export async function noteWaiting(deps: SyncDeps, reviewer: RunRecord, reading: Reading): Promise<void> {
  const review = reviewer.review!;
  if ("error" in reading || review.verdict !== "merge" || review.verdictRecord === undefined) return;
  const { facts } = reading;
  if (![facts.ci, facts.reviewedCi].includes("unavailable") || review.waiting?.head === facts.head) return;
  if (review.verdictRecord !== "saved") await settleRecord(deps, reviewer, facts);
  const record = await standingFor(deps, reviewer);
  if (!record) return;
  const patch = facts.patchIdentity ?? undefined;
  const waiting = { head: facts.head, verdictId: record.id, status: record.status, patchIdentity: patch };
  await deps.internal.update(reviewer.id, { waiting: { ...waiting, at: deps.now() } });
}

/** withChecks is a record that saw no checks, stating that the reviewed commit's have now all passed. */
function withChecks(record: VerdictRecord, at: number): VerdictRecord {
  const { carry: _carried, ...kept } = record;
  const ci = { kind: "ci" as const, pointer: `ci:${record.headSha}`, grade: 4 as const, checks: [CHECKS_NAME] };
  const next: VerdictRecord = {
    ...kept,
    supersedes: record.id,
    checks: record.checks.map((c) => (c.name === CHECKS_NAME ? { ...c, status: "holds" as const } : c)),
    evidence: [...record.evidence, ci],
    recordedAt: at,
  };
  return { ...next, id: `vrd_${verdictContentHash(next)}` as VerdictId };
}

/**
 * afterWaiting supersedes the verdict record saved while the checks were unavailable, once the reviewed commit's checks
 * passed, so the gate can act on it. The old record stays readable. It answers what the review waited for, if it did.
 */
export async function afterWaiting(deps: SyncDeps, reviewer: RunRecord, facts?: ReviewFacts) {
  const waited = (await deps.internal.get(reviewer.id))?.review?.waiting;
  if (!waited || !facts) return waited;
  const ci = facts.head === reviewer.review!.head ? facts.ci : facts.reviewedCi;
  const record = await standingFor(deps, reviewer);
  const unseen = record?.checks.some((c) => c.name === CHECKS_NAME && c.status === "not_checked");
  if (ci !== "green" || !record || !unseen) return waited;
  const context = { definitionHash: record.definitionHash, sourceHashes: [], envelopeHashes: [] };
  await deps.internal.appendVerdict!(withChecks(record, deps.now()), context);
  return waited;
}
