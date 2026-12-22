import type { GateOutcome } from "@/backend/review-policy/gate.ts";
import type { EventKind, FailureReason } from "@/core/log/enums.ts";
import type { EventDraft } from "@/core/log/types.ts";
import type { RunRecord } from "@/core/run.ts";

/** ReviewEvent is one event a reviewer's reading adds, as the kind and what to overlay on its draft. */
export interface ReviewEvent {
  kind: EventKind;
  over: Partial<EventDraft>;
}

/** GATE_REASON is the failure reason of a gate outcome that does not merge: a person decides, or the writer goes again. */
const GATE_REASON: Partial<Record<GateOutcome, FailureReason>> = {
  human: "merge_gate_blocked",
  iterate: "review_send_back",
};

/**
 * reviewEvents says what a reviewer session's change recorded (#195): a verdict whenever it changes, the gate's
 * decision once wboard acted, and the merge commit once it merged. A repeated reading or a deploy check settling adds
 * nothing. A gate that routes to a person is `merge_gate_blocked` (not for an `evidence_unsettled` reason), and one that sends the writer back is
 * `review_send_back`. The verdict has no `verdict_id` until #199, and its head SHA is display evidence.
 */
export function reviewEvents(before: RunRecord, after: RunRecord): ReviewEvent[] {
  const now = after.review;
  if (!now) return [];
  const was = before.review;
  const acted = now.action;
  const events: ReviewEvent[] = [];
  if (now.verdict && now.verdict !== was?.verdict) {
    const detail = { verdict: now.verdict, round: now.round, head_sha: now.head ?? null };
    events.push({ kind: "verdict_recorded", over: { detail } });
  }
  if (acted?.stage === "done" && was?.action?.stage !== "done") {
    const unsettled = acted.outcome === "human" && acted.reason.startsWith("evidence_unsettled");
    const failure_reason = unsettled ? "evidence_unsettled" : (GATE_REASON[acted.outcome] ?? null);
    events.push({
      kind: "gate_decided",
      over: {
        detail: {
          outcome: acted.outcome,
          ...(acted.waiverId && { waiver_id: acted.waiverId }),
          ...(acted.mergeRefused && { merge_refused: acted.mergeRefused }),
        },
        failure_reason,
      },
    });
  }
  if (acted?.mergeSha && acted.mergeSha !== was?.action?.mergeSha)
    events.push({ kind: "merge_recorded", over: { detail: { merge_sha: acted.mergeSha } } });
  return events;
}
