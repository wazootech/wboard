import type { GateOutcome } from "@/backend/review-policy/gate.ts";
import type { ReviewAction } from "@/backend/review-policy/record.ts";
import type { Waiting } from "@/backend/review-policy/waiting.ts";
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

/**
 * failureOf is the failure reason of a decision: the gate's code, else its outcome's. A claim written before the gate
 * gave codes has none, and only there is `evidence_unsettled` still read from the reason line.
 */
function failureOf({ outcome, reason, failureReason }: ReviewAction): FailureReason | null {
  const old = failureReason === undefined && outcome === "human" && reason.startsWith("evidence_unsettled");
  return old ? "evidence_unsettled" : (failureReason ?? GATE_REASON[outcome] ?? null);
}

/** waitingEvent is the `gate_decided` of a passed review that waits for checks (#140). */
function waitingEvent({ head, verdictId, status, patchIdentity }: Waiting): ReviewEvent {
  const detail = {
    outcome: "waiting",
    checks: "unavailable",
    verdict_status: status,
    head_sha: head,
    ...(patchIdentity && { patch_identity: patchIdentity }),
  };
  const over = { detail, subject: { verdict_id: verdictId }, failure_reason: "checks_unavailable" as const };
  return { kind: "gate_decided", over };
}

/** decidedEvent is the `gate_decided` of a finished action. Its subject names the verdict record it decided from. */
function decidedEvent(acted: ReviewAction): ReviewEvent {
  const { outcome, waiverId, verdictId, definition, sameFamily, mergeRefused, checks } = acted;
  const detail = {
    outcome,
    ...(waiverId && { waiver_id: waiverId }),
    ...(definition && { definition }),
    ...(sameFamily !== undefined && { same_family: sameFamily }),
    ...(mergeRefused && { merge_refused: mergeRefused }),
    ...(checks && { checks }),
  };
  const subject = { verdict_id: verdictId ?? null };
  return { kind: "gate_decided", over: { detail, subject, failure_reason: failureOf(acted) } };
}

/**
 * reviewEvents says what a reviewer session's change recorded (#195): a verdict whenever it changes, the gate's
 * decision once wboard acted, and the merge commit once it merged. A repeated reading or a deploy check settling adds
 * nothing. A gate that routes to a person is `merge_gate_blocked`, unless the gate gave a more exact code, and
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
  // The registry replaces `waiting` only for a new head or verdict, so a changed one is a new decision.
  if (now.waiting && now.waiting !== was?.waiting) events.push(waitingEvent(now.waiting));
  // A person's override stays the last word on a decision that waited.
  if (acted?.stage === "done" && was?.action?.stage !== "done" && !acted.overridden) events.push(decidedEvent(acted));
  if (acted?.mergeSha && acted.mergeSha !== was?.action?.mergeSha)
    events.push({ kind: "merge_recorded", over: { detail: { merge_sha: acted.mergeSha } } });
  return events;
}
