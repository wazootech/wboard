import { pullKey } from "@/backend/review-policy/pull.ts";
import {
  type GateOverride,
  OVERRIDE_CATEGORIES,
  type OverrideCategory,
  type Unreviewed,
  unreviewedOf,
} from "@/core/log/override.ts";
import type { LogEvent } from "@/core/log/types.ts";
import { isFinal } from "@/core/lifecycle.ts";
import type { RunRecord } from "@/core/run.ts";
import { MAX_WHY } from "@/core/seal/waiver.ts";
import { PATCH_PREFIX } from "@/core/verdict/diff-hash.ts";
import type { EventLog } from "@/worker/event-log.ts";
import { joinSensitive } from "@/worker/redact.ts";

/** RunsRead is the part of the run registry an override is checked against. */
export interface RunsRead {
  get(id: string): RunRecord | undefined;
  forTask(task: string): RunRecord[];
  /** verdictHeads lists the head of every verdict record a review run produced, carried ones included. */
  verdictHeads(run: RunRecord): string[];
}

/** Decision is the gate's stored answer a person may override. */
export interface Decision {
  run: RunRecord;
  event: LogEvent;
  outcome: string;
  /** reviewedHeads is every head a verdict of this review was about: the one read, and each one carried to. */
  reviewedHeads: string[];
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
 * problemWith says why the words or the patch may not be recorded. The object checks them itself: an event's detail can
 * never be redacted, so nothing else may get into it.
 */
function problemWith({ reasonCategory, headSha, patchIdentity, why }: Signing): string | undefined {
  if (!(OVERRIDE_CATEGORIES as readonly unknown[]).includes(reasonCategory)) return "not a reason category";
  if (typeof headSha !== "string" || !/^[0-9a-f]{40}$/.test(headSha)) return "not a commit SHA";
  const hex = typeof patchIdentity === "string" && patchIdentity.startsWith(PATCH_PREFIX);
  if (!hex || !/^[0-9a-f]{64}$/.test(patchIdentity.slice(PATCH_PREFIX.length))) return "not a patch identity";
  if (typeof why !== "string" || !why.trim() || why.length > MAX_WHY) return `why is 1 to ${MAX_WHY} characters`;
  return undefined;
}

/**
 * decisionOf is the review run's `gate_decided`, or throws why nothing here can be overridden: no decision, one that
 * merged, or a newer review of the same pull request that is running or gave a verdict.
 */
export function decisionOf(log: EventLog, runs: RunsRead, runId: string): Decision {
  const run = runs.get(runId);
  if (!run?.review) throw new Error("nothing to override: no such review");
  const event = eventsOf(log, "gate_decided", run.id).at(-1);
  if (!event) throw new Error("nothing to override: the gate has not decided this review");
  const outcome = String(event.detail.outcome);
  if (outcome === "merge") throw new Error("nothing to override: the gate allowed the merge");
  const pull = pullKey(run.task, run.review.pullRequest);
  const newer = runs.forTask(run.task).some(
    (r) =>
      r.review &&
      r.startedAt > run.startedAt &&
      pullKey(run.task, r.review.pullRequest) === pull &&
      // One that ended without a verdict replaces nothing, and a person may still have to decide.
      (!isFinal(r.state) || r.review.verdict),
  );
  if (newer) throw new Error("a newer review replaced this decision");
  const read = run.review.head ? [run.review.head] : [];
  const reviewedHeads = [...new Set([...read, ...runs.verdictHeads(run)])];
  return { run, event, outcome, reviewedHeads };
}

const viewOf = (event: LogEvent): GateOverride => ({
  seq: event.seq,
  decisionSeq: event.subject.supersedes_seq ?? 0,
  by: event.actor.profile_id ?? "",
  reasonCategory: event.detail.reason_category as OverrideCategory,
  headSha: String(event.detail.head_sha),
  patchIdentity: String(event.detail.patch_identity),
  unreviewedHead: event.detail.unreviewed_head as Unreviewed,
  at: event.recorded_at,
});

/** overridesOf lists the overrides recorded for a review's decision, oldest first. */
export const overridesOf = (log: EventLog, runId: string): GateOverride[] =>
  eventsOf(log, "gate_overridden", runId).map(viewOf);

/**
 * recordOverride appends `gate_overridden`, superseding the decision. It only records: nothing reads it to merge. Each
 * person holds one override of a decision, head and patch: saying the same thing again gets it back, and saying
 * something else is refused. The check and the append share a transaction.
 */
export function recordOverride(log: EventLog, decision: Decision, asked: Signing): GateOverride {
  return log.transactionSync(() => {
    const problem = problemWith(asked);
    if (problem) throw new Error(`override refused: ${problem}`);
    const { run, event, reviewedHeads } = decision;
    if (asked.decisionSeq !== event.seq) throw new Error("the gate decision changed since the preview");
    const held = eventsOf(log, "gate_overridden", run.id).find((e) => {
      const v = viewOf(e);
      const here = v.decisionSeq === event.seq && v.headSha === asked.headSha;
      return here && v.patchIdentity === asked.patchIdentity && v.by === asked.person;
    });
    if (held) {
      const same = viewOf(held).reasonCategory === asked.reasonCategory && held.sensitive?.why === asked.why;
      if (same) return viewOf(held);
      throw new Error("your override of this decision is already recorded; nothing new was recorded");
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
      },
      content_hashes: [],
      sensitive: { why: asked.why },
    });
    return viewOf(added);
  });
}
