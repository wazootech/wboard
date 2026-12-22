import type { EventDraft } from "@/core/log/types.ts";
import { pickItemFields } from "@/core/scm/event-ref.ts";

/**
 * segmentMarker is the `run_segment_started` event that precedes a run's event when other events came after its last
 * one, naming the range it did not write. It is built from scratch: its subject has only the work item and run, and
 * its terminal code, failure reason, activity, and definition hash are null, so it never reads as the event it precedes.
 */
export function segmentMarker(draft: EventDraft, from_seq: number, to_seq: number): EventDraft {
  const { work_item, run_id } = draft.subject;
  const item = { work_item, ...pickItemFields(draft.subject) };
  const none = { attempt_id: null, delegation_id: null, message_id: null, verdict_id: null, checkpoint_id: null };
  return {
    kind: "run_segment_started",
    actor: { kind: "system", profile_id: null, agent_profile_id: null },
    subject: { ...item, run_id, ...none, target_run_id: null, supersedes_seq: null },
    terminal_code: null,
    failure_reason: null,
    activity: null,
    definition_hash: null,
    observed_at: draft.observed_at,
    detail: { from_seq, to_seq },
    content_hashes: [],
    sensitive: null,
  };
}
