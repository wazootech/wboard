import type { FirstRead } from "@/backend/review-policy/recording.ts";
import type { RunRecord } from "@/core/run.ts";
import type { ProfileId } from "@/core/profile.ts";
import type { CheckpointSeal } from "@/core/seal/types.ts";
import { verdictPull } from "@/core/verdict/card-record.ts";
import { fromReviewer } from "@/core/verdict/from-reviewer.ts";
import { verdictContentHash } from "@/core/verdict/hash.ts";
import type { RunId, VerdictId } from "@/core/verdict/ids.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import type { SyncDeps } from "@/worker/cloud-sync.ts";

/**
 * Recording a reviewer's verdict object (#323). The merge gate decides from the record
 * (#326). It keeps metadata only, never finding text.
 */

/** sealAt is the ID of the writer's seal that nothing supersedes and whose scope ends at the reviewed head, or null. */
export function sealAt(seals: readonly CheckpointSeal[], head: string): string | null {
  const replaced = new Set(seals.map((s) => s.supersedesSealId));
  const live = seals.filter((s) => !replaced.has(s.id) && s.scopes.some((scope) => scope.endRef === head));
  return live.at(-1)?.id ?? null;
}

/** current is the verdict of a work item and pull request that no other supersedes. */
function current(all: readonly VerdictRecord[], pullRequest: string): VerdictRecord | undefined {
  const replaced = new Set(all.map((v) => v.supersedes));
  return all.find((v) => v.pullRequest === pullRequest && !replaced.has(v.id));
}

/** NoRecord is a refusal no retry can change: this review never gets a record. */
export class NoRecord extends Error {}

/** outranked is true when the current record's review is of a later round than this one, or its round is unknown. */
async function outranked(internal: SyncDeps["internal"], before: VerdictRecord, round: number): Promise<boolean> {
  const run = before.verifier.runId ? await internal.get(before.verifier.runId) : undefined;
  return !(run?.review !== undefined && run.review.round <= round);
}

/**
 * recordVerdict records the verdict object for a completed review, once: it returns without a write when a record of
 * this reviewer run exists, and a later round supersedes the pull request's current record. A late record from an older
 * round is refused (#326). It throws on a failure, NoRecord when a retry would end the same way; the caller logs it.
 * With `again`, this run's current record is superseded when `read` makes a different one: the record saved for a wait
 * (#140) states what was seen then, and the decision is made from what is seen now.
 */
export async function recordVerdict(
  deps: SyncDeps,
  reviewer: RunRecord,
  read?: Partial<FirstRead>,
  again = false,
): Promise<void> {
  const { internal } = deps;
  const review = reviewer.review;
  if (!internal.verdicts || !internal.appendVerdict || !review?.verdict) return;
  if (!review.writer) throw new NoRecord(`${reviewer.id} names no writer`);
  const task = reviewer.task;
  const pullRequest = verdictPull(task, review.pullRequest);
  if (pullRequest === undefined) throw new NoRecord("the pull request is not in the repository");
  const all = await internal.verdicts(task);
  const before = current(all, pullRequest);
  const mine = all.some((v) => v.verifier.runId === reviewer.id);
  // A carry is the gate's own newer record of this run, and another run's record is never taken back.
  if (mine && !(again && before?.verifier.runId === reviewer.id && !before.carry)) return;
  const writer = await internal.get(review.writer);
  const { head, baseSha, syncHash, syncBase } = review;
  if (!writer?.profile || !head || !baseSha || !syncHash || !syncBase) {
    const lost = !writer?.profile
      ? "the writer names no profile"
      : "review start did not read the patch and base branch";
    throw new NoRecord(`no inputs for ${reviewer.id}: ${lost}`);
  }
  const covered = review.covered;
  const seals = (await internal.sealsFor?.(writer.id)) ?? [];
  const made = fromReviewer({
    report: {
      verdict: review.verdict,
      summary: review.summary ?? "",
      ...(review.findings && { findings: review.findings }),
      ...(review.outputHash && { outputHash: review.outputHash }),
    },
    review: {
      pullRequest,
      round: review.round,
      head,
      baseSha,
      patchIdentity: review.patchIdentity ?? null,
      syncHash,
      syncBase,
      truncated: review.truncated === true,
    },
    cover: {
      changedPaths: read?.paths ?? covered ?? [],
      coveredPaths: covered ?? [],
      diffCut: review.diffCut ?? review.truncated === true,
      issueCut: review.issueCut ?? review.truncated === true,
    },
    // Unavailable, never green, when the pull request could not be read.
    ci: read?.ci ?? "unavailable",
    workItem: task,
    writer: {
      runId: writer.id as RunId,
      model: writer.model,
      harness: writer.harness,
      personProfile: writer.profile as ProfileId,
    },
    reviewer: {
      runId: reviewer.id as RunId,
      model: reviewer.model,
      harness: reviewer.harness,
      placement: reviewer.kind,
    },
    delegationId: writer.delegation ?? null,
    definitionHash: writer.definition?.hash ?? null,
    checkpointId: read?.checkpointId !== undefined ? read.checkpointId : sealAt(seals, head),
    now: read?.at ?? deps.now(),
  });
  if (!made.ok) throw new NoRecord(`verdict refused: ${made.refusal}`);
  // The same facts make the same record: its ID with the old one's time and link is the old ID.
  const { supersedes } = before ?? {};
  const unchanged = { ...made.record, org: before?.org ?? "", ...(supersedes && { supersedes }) };
  if (mine && before && `vrd_${verdictContentHash({ ...unchanged, recordedAt: before.recordedAt })}` === before.id)
    return;
  if (before && (await outranked(internal, before, review.round)))
    throw new NoRecord(`${reviewer.id} is an older round`);
  // The org is the one this access reaches, as a seal's is: the store refuses a record that names another.
  const org = internal.org ?? made.record.org;
  const record = { ...made.record, org, ...(before && { supersedes: before.id }) };
  const id = `vrd_${verdictContentHash(record)}` as VerdictId;
  const context = { definitionHash: record.definitionHash, sourceHashes: [], envelopeHashes: [] };
  await internal.appendVerdict({ ...record, id }, context);
}
