import type { EventKind } from "@/core/log/enums.ts";
import type { Actor, EventDraft } from "@/core/log/types.ts";
import { workItemKey } from "@/core/scm/record-ref.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import type { EventLog } from "@/worker/event-log.ts";

/** SYSTEM is the actor of a verdict event. It names no person. */
const SYSTEM: Actor = { kind: "system", profile_id: null, agent_profile_id: null };

/** recordedDetail holds hashes, refs, counts and enums of a record, never finding text, a path or a body. */
function recordedDetail(r: VerdictRecord, contentHash: string): EventDraft["detail"] {
  const v = r.verifier;
  const grade = Math.max(0, ...r.evidence.map((e) => e.grade));
  return {
    status: r.status,
    patch_identity: r.patchIdentity,
    content_hash: contentHash,
    producer_kind: v.kind,
    placement: v.placement,
    agent_profile: v.agentProfile,
    author_agent_profile: r.authorAgentProfile,
    same_family: r.sameFamily,
    grade: grade === 0 ? null : grade,
    finding_blocking: r.findingTotals.blocking,
    finding_minor: r.findingTotals.minor,
    finding_nit: r.findingTotals.nit,
    head_sha: r.headSha,
    ...(r.carry
      ? { old_head: r.carry.oldHead, new_head: r.carry.newHead, old_base: r.carry.oldBase, new_base: r.carry.newBase }
      : {}),
  };
}

/** VerdictEvents appends the verdict events of #195 in the transaction of the row they record. */
export class VerdictEvents {
  constructor(private readonly log: EventLog) {}

  /** org is the log's org, which every verdict it holds must name. */
  org(): string {
    return this.log.org();
  }

  /** atomically runs a store's write and its appends together, so a failed append rolls the write back. */
  atomically<T>(work: () => T): T {
    return this.log.transactionSync(work);
  }

  private emit(kind: EventKind, r: VerdictRecord, over: Partial<EventDraft>, subject: Partial<EventDraft["subject"]>) {
    this.log.append({
      kind,
      actor: SYSTEM,
      subject: {
        work_item: r.workItem,
        ...workItemKey(r.workItemRef),
        run_id: null,
        attempt_id: null,
        delegation_id: null,
        message_id: null,
        verdict_id: r.id,
        checkpoint_id: null,
        target_run_id: null,
        supersedes_seq: null,
        ...subject,
      },
      terminal_code: null,
      failure_reason: null,
      activity: null,
      definition_hash: r.definitionHash,
      observed_at: r.recordedAt,
      detail: {},
      content_hashes: [],
      sensitive: null,
      ...over,
    });
  }

  /** recorded logs a new verdict, with hashes, counts and enums only. */
  recorded(r: VerdictRecord, contentHash: string): void {
    const subject = { run_id: r.verifier.runId, checkpoint_id: r.checkpointId, delegation_id: r.delegationId };
    this.emit("verdict_recorded", r, { detail: recordedDetail(r, contentHash) }, subject);
  }

  /** superseded logs the old verdict as replaced, pointing at its own `verdict_recorded` event. */
  superseded(old: VerdictRecord, by: VerdictRecord, recordedSeq: number | null): void {
    const over = { terminal_code: "superseded" as const, detail: { superseded_by: by.id }, observed_at: by.recordedAt };
    this.emit("verdict_superseded", old, over, { supersedes_seq: recordedSeq });
  }
}
