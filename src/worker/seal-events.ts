import type { EventKind } from "@/core/log/enums.ts";
import type { Actor, EventDraft } from "@/core/log/types.ts";
import type { CheckpointSeal, SealScope, SettlementState } from "@/core/seal/types.ts";
import { itemFields } from "@/core/scm/event-ref.ts";
import { itemRef } from "@/worker/record-refs.ts";
import type { EventLog } from "@/worker/event-log.ts";

/** SYSTEM is the actor of a seal event. It names no person. */
const SYSTEM: Actor = { kind: "system", profile_id: null, agent_profile_id: null };

/** SettlementChange is a run's new settlement state, and the counts the event keeps. */
export interface SettlementChange {
  state: SettlementState;
  partial: boolean;
  readyCount: number;
}

function sealDetail(seal: CheckpointSeal): EventDraft["detail"] {
  const scope: SealScope | undefined = seal.scopes[0];
  return {
    content_hash: seal.contentHash,
    scope_count: seal.scopes.length,
    repository: scope?.repository ?? null,
    end_ref: scope?.endRef ?? null,
    patch_identity: scope?.patchIdentity ?? null,
    authored_paths_hash: scope?.authoredPathsHash ?? null,
    path_count: scope?.authoredPaths.length ?? null,
    scope_status: scope?.status ?? null,
    capture_failure: scope?.failure ?? null,
    provider_end: seal.providerEnd,
    supersedes: seal.supersedesSealId,
    parent_seal: seal.parentSealId,
  };
}

/** SealEvents appends the checkpoint events of #195 in the transaction of the row they record. Details hold hashes and counts, never paths. */
export class SealEvents {
  constructor(private readonly log: EventLog) {}

  /** org is the log's org, which every seal it holds must name. */
  org(): string {
    return this.log.org();
  }

  /** atomically runs a store's write and its appends together, so a failed append rolls the write back. */
  atomically<T>(work: () => T): T {
    return this.log.transactionSync(work);
  }

  private emit(kind: EventKind, seal: CheckpointSeal, task: string, over: Partial<EventDraft>): void {
    this.log.append({
      kind,
      actor: SYSTEM,
      subject: {
        work_item: task,
        ...itemFields(itemRef(seal.scopes.find((s) => s.repository === task.split("#")[0])?.repositoryRef, task)),
        run_id: seal.runId,
        attempt_id: seal.attemptId,
        delegation_id: seal.delegationId,
        message_id: null,
        verdict_id: null,
        checkpoint_id: seal.id,
        target_run_id: null,
        supersedes_seq: null,
      },
      terminal_code: null,
      failure_reason: null,
      activity: null,
      definition_hash: seal.definitionHash,
      observed_at: seal.capturedAt,
      detail: {},
      content_hashes: [],
      sensitive: null,
      ...over,
    });
  }

  created(seal: CheckpointSeal, task: string): void {
    this.emit("checkpoint_created", seal, task, { detail: sealDetail(seal) });
  }

  sealed(seal: CheckpointSeal, task: string): void {
    this.emit("checkpoint_sealed", seal, task, { detail: sealDetail(seal) });
  }

  /** recaptureRequested logs a person's request to recapture a failed seal. It names the person, never a body. */
  recaptureRequested(seal: CheckpointSeal, task: string, profileId: string, now: number): void {
    this.emit("decision_recorded", seal, task, {
      actor: { kind: "human", profile_id: profileId, agent_profile_id: null },
      observed_at: now,
      detail: { decision: "recapture_requested" },
    });
  }

  settled(seal: CheckpointSeal, task: string, change: SettlementChange): void {
    const detail = {
      state: change.state,
      partial: change.partial,
      ready_count: change.readyCount,
      scope_count: seal.scopes.length,
    };
    const over: Partial<EventDraft> = { detail };
    if (change.state === "evidence_settled") over.terminal_code = "completed";
    if (change.state === "settlement_failed") {
      over.terminal_code = "failed";
      over.failure_reason = "evidence_unsettled";
    }
    this.emit("checkpoint_settlement_recorded", seal, task, over);
  }
}
