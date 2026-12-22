import { pullKey } from "@/backend/review-policy/pull.ts";
import type { GateOverride, OverrideCategory } from "@/core/log/override.ts";
import type { LogEvent } from "@/core/log/types.ts";
import type { RunRecord } from "@/core/run.ts";
import type { EventLog } from "@/worker/event-log.ts";
import { joinSensitive } from "@/worker/redact.ts";

/** RunsRead is the part of the run registry an override is checked against. */
export interface RunsRead {
  get(id: string): RunRecord | undefined;
  forTask(task: string): RunRecord[];
}

/** Decision is the gate's stored answer a person may override. */
export interface Decision {
  run: RunRecord;
  event: LogEvent;
  outcome: string;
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
 * merged, or a newer review of the same pull request.
 */
export function decisionOf(log: EventLog, runs: RunsRead, runId: string): Decision {
  const run = runs.get(runId);
  if (!run?.review) throw new Error("nothing to override: no such review");
  const event = eventsOf(log, "gate_decided", run.id).at(-1);
  if (!event) throw new Error("nothing to override: the gate has not decided this review");
  const outcome = String(event.detail.outcome);
  if (outcome === "merge") throw new Error("nothing to override: the gate allowed the merge");
  const pull = pullKey(run.task, run.review.pullRequest);
  const newer = runs
    .forTask(run.task)
    .some((r) => r.review && r.startedAt > run.startedAt && pullKey(run.task, r.review.pullRequest) === pull);
  if (newer) throw new Error("a newer review replaced this decision");
  return { run, event, outcome };
}

const viewOf = (event: LogEvent): GateOverride => ({
  seq: event.seq,
  decisionSeq: event.subject.supersedes_seq ?? 0,
  by: event.actor.profile_id ?? "",
  reasonCategory: event.detail.reason_category as OverrideCategory,
  headSha: String(event.detail.head_sha),
  patchIdentity: String(event.detail.patch_identity),
  at: event.recorded_at,
});

/** overridesOf lists the overrides recorded for a review's decision, oldest first. */
export const overridesOf = (log: EventLog, runId: string): GateOverride[] =>
  eventsOf(log, "gate_overridden", runId).map(viewOf);

/**
 * recordOverride appends `gate_overridden`, superseding the decision. It only records: nothing reads it to merge. One
 * decision, head and patch hold one override: the same person saying the same thing again gets it back, and anything
 * else is refused. The check and the append share a transaction.
 */
export function recordOverride(log: EventLog, decision: Decision, asked: Signing): GateOverride {
  return log.transactionSync(() => {
    const { run, event } = decision;
    if (asked.decisionSeq !== event.seq) throw new Error("the gate decision changed since the preview");
    const held = eventsOf(log, "gate_overridden", run.id).find((e) => {
      const v = viewOf(e);
      return v.decisionSeq === event.seq && v.headSha === asked.headSha && v.patchIdentity === asked.patchIdentity;
    });
    if (held) {
      const { by, reasonCategory } = viewOf(held);
      const same = by === asked.person && reasonCategory === asked.reasonCategory && held.sensitive?.why === asked.why;
      if (same) return viewOf(held);
      throw new Error(`an override of this decision is already recorded, by ${by}; nothing new was recorded`);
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
      },
      content_hashes: [],
      sensitive: { why: asked.why },
    });
    return viewOf(added);
  });
}
