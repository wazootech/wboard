import type { GateOutcome } from "@/backend/review-policy/gate.ts";
import type { ReviewAction } from "@/backend/review-policy/record.ts";
import type { EventKind, FailureReason } from "@/core/log/enums.ts";
import type { EventDraft, LogEvent } from "@/core/log/types.ts";
import type { RunRecord } from "@/core/run.ts";

/** ReviewEvent is one event a reviewer's reading adds, as the kind and what to overlay on its draft. */
export interface ReviewEvent {
  kind: EventKind;
  over: Partial<Omit<EventDraft, "subject">> & { subject?: Partial<LogEvent["subject"]> };
}

/** GATE_REASON is the failure reason of a gate outcome that does not merge: a person decides, or the writer goes again. */
const GATE_REASON: Partial<Record<GateOutcome, FailureReason>> = {
  human: "merge_gate_blocked",
  iterate: "review_send_back",
};

/** GATE_CODES are the failure reasons a gate's reason line starts with, which say more than the outcome does. */
const GATE_CODES = ["evidence_unsettled", "definition_stale", "checks_unavailable"] as const;

/** failureOf is the failure reason of a decision: the code its reason starts with, else its outcome's. */
function failureOf({ outcome, reason }: ReviewAction): FailureReason | null {
  const code = outcome === "human" ? GATE_CODES.find((c) => reason.startsWith(`${c}:`)) : undefined;
  return code ?? GATE_REASON[outcome] ?? null;
}

/** decidedEvent is the `gate_decided` of a finished action. Its subject names the verdict record it decided from. */
function decidedEvent(acted: ReviewAction): ReviewEvent {
  const { outcome, waiverId, verdictId, definition, sameFamily } = acted;
  const detail = {
    outcome,
    ...(waiverId && { waiver_id: waiverId }),
    ...(definition && { definition }),
    ...(sameFamily !== undefined && { same_family: sameFamily }),
  };
  const subject = { verdict_id: verdictId ?? null };
  return { kind: "gate_decided", over: { detail, subject, failure_reason: failureOf(acted) } };
}

/**
 * reviewEvents says what a reviewer session's change recorded (#195): a verdict whenever it changes, the gate's
 * decision once wboard acted, and the merge commit once it merged. A repeated reading or a deploy check settling adds
 * nothing. A gate that routes to a person is `merge_gate_blocked`, unless its reason starts with a more exact code, and
 * one that sends the writer back is `review_send_back`. This `verdict_recorded` is the reviewer's own, with no
 * `verdict_id`; the verdict store logs the record's.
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
  if (acted?.stage === "done" && was?.action?.stage !== "done") events.push(decidedEvent(acted));
  if (acted?.mergeSha && acted.mergeSha !== was?.action?.mergeSha)
    events.push({ kind: "merge_recorded", over: { detail: { merge_sha: acted.mergeSha } } });
  return events;
}
