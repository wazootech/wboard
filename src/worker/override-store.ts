import { nothingToOverride, objected } from "@/backend/review-policy/objection.ts";
import { samePull } from "@/backend/review-policy/pull.ts";
import {
  type GateOverride,
  type MergeMark,
  type OverrideCategory,
  type Unreviewed,
  unreviewedOf,
} from "@/core/log/override.ts";
import type { LogEvent } from "@/core/log/types.ts";
import { isFinal } from "@/core/lifecycle.ts";
import type { RunRecord } from "@/core/run.ts";
import type { EventLog } from "@/worker/event-log.ts";
import { markDetail, mergeRefusal, problemWith } from "@/worker/override-checks.ts";
import { joinSensitive } from "@/worker/redact.ts";
import { Said } from "@/core/scm/transient.ts";

/** RunsRead is the part of the run registry an override is checked against. */
export interface RunsRead {
  get(id: string): RunRecord | undefined;
  /**
   * surelyOfItem returns the runs surely of a review's work item. One only guessed to be of its repository blocks
   * nothing: a person has no way to say it is not.
   */
  surelyOfItem(review: RunRecord): RunRecord[];
  /** verdictHeads lists the head of every verdict record a review run produced, carried ones included. */
  verdictHeads(run: RunRecord): string[];
  verdict(id: string): { headSha: string; patchIdentity: string | null } | undefined;
}

/** Decision is the gate's stored answer a person may override. */
export interface Decision {
  run: RunRecord;
  event: LogEvent;
  outcome: string;
  /** reviewedHeads is every head a verdict of this review was about: the one read, and each one carried to. */
  reviewedHeads: string[];
  /** verdict is the verdict record the gate decided from, when it named one. */
  verdict?: { headSha: string; patchIdentity: string | null };
  reason: string;
  /** question is what a gap leaves to decide (#251), when the action holds one. */
  question?: string;
  mergeAttempted?: boolean;
}

/** Signing is one override to record, for the profile the object found for the signed-in account. */
export interface Signing {
  person: string;
  decisionSeq: number;
  headSha: string;
  patchIdentity: string;
  reasonCategory: OverrideCategory;
  why: string;
  ownRun: boolean;
  /** merge is set when GitHub says the pull request is already merged. */
  merge?: MergeMark;
}

const eventsOf = (log: EventLog, kind: string, runId: string): LogEvent[] =>
  log.sql
    .exec(
      `SELECT e.seq, e.envelope, s.fields FROM events e LEFT JOIN event_sensitive s ON s.seq = e.seq
       WHERE e.kind = ? AND e.run_id = ? ORDER BY e.seq`,
      kind,
      runId,
    )
    .toArray()
    .map((row) => joinSensitive(log, row));

/**
 * decisionOf is the review run's `gate_decided`, or throws why nothing here can be overridden: no decision, one that
 * merged, or a newer review of the same pull request that is running or gave a verdict.
 */
export function decisionOf(log: EventLog, runs: RunsRead, runId: string): Decision {
  const run = runs.get(runId);
  if (!run?.review) throw new Said("nothing to override: no such review");
  const event = eventsOf(log, "gate_decided", run.id).at(-1);
  if (!event) throw new Said("nothing to override: the gate has not decided this review");
  const outcome = String(event.detail.outcome);
  if (outcome === "merge") throw new Said("nothing to override: the gate allowed the merge");
  const { action } = run.review;
  if (action && !objected(action)) throw new Said(nothingToOverride(action.reason));
  const { pullRequest } = run.review;
  const newer = runs.surelyOfItem(run).some(
    (r) =>
      r.review &&
      r.startedAt > run.startedAt &&
      samePull(run.task, pullRequest, r) &&
      // One that ended without a verdict replaces nothing, and a person may still have to decide.
      (!isFinal(r.state) || r.review.verdict),
  );
  if (newer) throw new Said("a newer review replaced this decision");
  const read = run.review.head ? [run.review.head] : [];
  const reviewedHeads = [...new Set([...read, ...runs.verdictHeads(run)])];
  const id = event.subject.verdict_id;
  const verdict = id ? runs.verdict(id) : undefined;
  const { reason = "", mergeAttempted, ask } = run.review.action ?? {};
  const asks = ask && { question: ask.question };
  return { run, event, outcome, reviewedHeads, ...(verdict && { verdict }), reason, ...asks, mergeAttempted };
}

const viewOf = (event: LogEvent): GateOverride => ({
  seq: event.seq,
  decisionSeq: event.subject.supersedes_seq ?? 0,
  by: event.actor.profile_id ?? "",
  reasonCategory: event.detail.reason_category as OverrideCategory,
  headSha: String(event.detail.head_sha),
  patchIdentity: String(event.detail.patch_identity),
  unreviewedHead: event.detail.unreviewed_head as Unreviewed,
  ...(event.detail.after_merge === true && {
    merge: { sha: String(event.detail.merge_sha), bySelf: event.detail.merged_by_self as MergeMark["bySelf"] },
  }),
  at: event.recorded_at,
});

/** overridesOf lists the overrides recorded for a review's decision, oldest first. */
export const overridesOf = (log: EventLog, runId: string): GateOverride[] =>
  eventsOf(log, "gate_overridden", runId).map(viewOf);

/**
 * recordOverride appends `gate_overridden`, superseding the decision. It only records: nothing reads it to merge. Each
 * person holds one override of a decision, head and patch before the merge and one after it: saying the same thing
 * again gets it back, and saying something else is refused. The check and the append share a transaction.
 */
export function recordOverride(log: EventLog, decision: Decision, asked: Signing): GateOverride {
  return log.transactionSync(() => {
    const problem = problemWith(asked);
    if (problem) throw new Said(`override refused: ${problem}`);
    const { run, event, reviewedHeads } = decision;
    if (asked.decisionSeq !== event.seq) throw new Said("the gate decision changed since the preview");
    const { headSha, patchIdentity, merge } = asked;
    const refusal = merge && mergeRefusal(log, decision, { headSha, patchIdentity, mergeSha: merge.sha });
    if (refusal) throw new Said(`override refused: ${refusal}`);
    const held = eventsOf(log, "gate_overridden", run.id).find((e) => {
      const v = viewOf(e);
      const here = v.decisionSeq === event.seq && v.headSha === asked.headSha;
      const side = !v.merge === !asked.merge;
      return here && side && v.patchIdentity === asked.patchIdentity && v.by === asked.person;
    });
    if (held) {
      const same = viewOf(held).reasonCategory === asked.reasonCategory && held.sensitive?.why === asked.why;
      if (same) return viewOf(held);
      throw new Said("your override of this decision is already recorded; nothing new was recorded");
    }
    const added = log.append({
      kind: "gate_overridden",
      actor: { kind: "human", profile_id: asked.person, agent_profile_id: null },
      subject: { ...event.subject, supersedes_seq: event.seq },
      terminal_code: null,
      failure_reason: null,
      activity: null,
      definition_hash: event.definition_hash,
      observed_at: Date.now(),
      detail: {
        reason_category: asked.reasonCategory,
        head_sha: asked.headSha,
        patch_identity: asked.patchIdentity,
        ...(asked.ownRun && { own_run: true }),
        unreviewed_head: unreviewedOf(asked.headSha, reviewedHeads),
        ...markDetail(asked.merge),
      },
      content_hashes: [],
      sensitive: { why: asked.why },
    });
    return viewOf(added);
  });
}
