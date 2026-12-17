import type { EventKind } from "@/core/log/enums.ts";
import type { EventDraft } from "@/core/log/types.ts";
import type { SessionRecord } from "@/core/session.ts";

/** ReviewEvent is one event a reviewer's reading adds, as the kind and what to overlay on its draft. */
export interface ReviewEvent {
  kind: EventKind;
  over: Partial<EventDraft>;
}

/**
 * reviewEvents says what a reviewer session's change recorded (#195): a new verdict, the gate's decision once wboard
 * acted, and the merge commit once it merged. Each is emitted when it first appears on the record, so a repeated
 * reading or a deploy check settling adds nothing. A gate that routes to a person is `merge_gate_blocked`. The verdict
 * has no `verdict_id` until #199, and its head SHA is display evidence.
 */
export function reviewEvents(before: SessionRecord, after: SessionRecord): ReviewEvent[] {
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
    const failure_reason = acted.outcome === "human" ? ("merge_gate_blocked" as const) : null;
    events.push({ kind: "gate_decided", over: { detail: { outcome: acted.outcome }, failure_reason } });
  }
  if (acted?.mergeSha && acted.mergeSha !== was?.action?.mergeSha)
    events.push({ kind: "merge_recorded", over: { detail: { merge_sha: acted.mergeSha } } });
  return events;
}
