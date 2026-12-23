import type { RunRecord } from "@/core/run.ts";
import type { WaiverRevocation } from "@/core/seal/revocation.ts";
import type { SettlementWaiver } from "@/core/seal/waiver.ts";
import { itemFields } from "@/core/scm/event-ref.ts";
import { itemRef } from "@/worker/record-refs.ts";
import type { EventLog } from "@/worker/event-log.ts";

/** waivedFields are the subject fields of a waiver's event, from the waiver's own reference. */
function waivedFields(waiver: SettlementWaiver, task: string) {
  const at = waiver.scopes.indexOf(task.split("#")[0] as string);
  return itemFields(itemRef(waiver.scopeRefs?.[at], task));
}

/** WaiverEvents appends `verdict_waiver_recorded` in the transaction of the row it records, waiver or withdrawal. */
export class WaiverEvents {
  constructor(private readonly log: EventLog) {}

  /** org is the log's org, which every waiver it holds must name. */
  org(): string {
    return this.log.org();
  }

  /** atomically runs a store's write and its append together, so a refused append rolls the write back. */
  atomically<T>(work: () => T): T {
    return this.log.transactionSync(work);
  }

  /**
   * recorded logs a waiver: refs, a hash, and counts. Its `why` is only sensitive metadata; no path list is kept.
   * `ownRun` marks one the person who started the run signed.
   */
  recorded(waiver: SettlementWaiver, task: string, delegationId: string | null, ownRun = false): void {
    this.log.append({
      kind: "verdict_waiver_recorded",
      actor: { kind: "human", profile_id: waiver.waivedBy, agent_profile_id: null },
      subject: {
        work_item: task,
        ...waivedFields(waiver, task),
        run_id: waiver.runId,
        attempt_id: null,
        delegation_id: delegationId,
        message_id: null,
        verdict_id: null,
        checkpoint_id: waiver.sealId,
        target_run_id: null,
        supersedes_seq: waiver.supersedes > 0 ? waiver.supersedes : null,
      },
      terminal_code: null,
      failure_reason: null,
      activity: null,
      definition_hash: null,
      observed_at: waiver.signedAt,
      detail: {
        waiver_kind: "settlement",
        waiver_id: waiver.id,
        patch_identity: waiver.patchIdentity,
        scopes: waiver.scopes.length,
        reason_category: waiver.reasonCategory,
        waived_by: waiver.waivedBy,
        ...(ownRun && { own_run: true }),
      },
      content_hashes: [],
      // The salt goes with the text, so redaction deletes both and the row's digest cannot be guessed back.
      sensitive: { why: waiver.why ?? "", labels: { why_salt: waiver.whySalt ?? "" } },
    });
  }

  /** withdrawn logs a withdrawal, superseding the event that recorded the waiver. It has no sensitive fields. */
  withdrawn(revocation: WaiverRevocation, waiver: SettlementWaiver, run: RunRecord, supersedes: number | null): void {
    this.log.append({
      kind: "verdict_waiver_recorded",
      actor: { kind: "human", profile_id: revocation.withdrawnBy, agent_profile_id: null },
      subject: {
        work_item: run.task,
        ...waivedFields(waiver, run.task),
        run_id: waiver.runId,
        attempt_id: null,
        delegation_id: run.delegation ?? null,
        message_id: null,
        verdict_id: null,
        checkpoint_id: waiver.sealId,
        target_run_id: null,
        supersedes_seq: supersedes,
      },
      terminal_code: null,
      failure_reason: null,
      activity: null,
      definition_hash: null,
      observed_at: revocation.signedAt,
      detail: { waiver_kind: "settlement_withdrawn", waiver_id: waiver.id },
      content_hashes: [],
      sensitive: null,
    });
  }
}
