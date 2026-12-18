import type { Delegation, Narrowing } from "@/core/delegation/types.ts";
import type { EventKind } from "@/core/log/enums.ts";
import type { Actor, EventDraft } from "@/core/log/types.ts";
import type { EventLog } from "@/worker/event-log.ts";

/** SYSTEM is the actor of a change nobody made by hand, such as an expiry. */
const SYSTEM: Actor = { kind: "system", profile_id: null, agent_profile_id: null };

const human = (profile: string): Actor => ({ kind: "human", profile_id: profile, agent_profile_id: null });

/** DelegationEvents appends the delegation events of #195 in the transaction of the row change they record. */
export class DelegationEvents {
  constructor(private readonly log: EventLog) {}

  /** atomically runs a store's write and its appends together, so a failed append rolls the write back. */
  atomically<T>(work: () => T): T {
    return this.log.transactionSync(work);
  }

  private emit(kind: EventKind, d: Delegation, at: number, over: Partial<EventDraft>): void {
    this.log.append({
      kind,
      actor: SYSTEM,
      subject: {
        work_item: d.granted.workItem,
        run_id: null,
        attempt_id: null,
        delegation_id: d.id,
        message_id: null,
        verdict_id: null,
        checkpoint_id: null,
        target_run_id: null,
        supersedes_seq: null,
      },
      terminal_code: null,
      failure_reason: null,
      activity: null,
      definition_hash: null,
      observed_at: at,
      detail: {},
      content_hashes: [],
      sensitive: null,
      ...over,
    });
  }

  drafted(d: Delegation, at: number): void {
    const detail = { delegation_kind: d.kind, terms_hash: d.termsHash };
    this.emit("delegation_draft_created", d, at, { actor: human(d.delegator), detail });
  }

  confirmed(d: Delegation, by: string, at: number): void {
    this.emit("delegation_confirmed", d, at, { actor: human(by), detail: { terms_hash: d.termsHash } });
  }

  granted(d: Delegation, by: string, at: number): void {
    const t = d.granted;
    const detail: EventDraft["detail"] = {
      delegation_kind: d.kind,
      terms_hash: d.termsHash,
      repo: t.repo,
      payer: t.payer.value.payer,
      budget_cents: t.budgetCeilingCents.value,
      expires_at: t.expiresAt.value,
      max_write_runs: t.maxWriteRuns.value,
      bits: JSON.stringify(t.bits.value),
      model: t.model.value.chosen,
      models: t.model.value.allow.join(","),
    };
    if (d.supersedes) detail.supersedes = d.supersedes;
    this.emit("delegation_granted", d, at, { actor: human(by), detail });
  }

  narrowed(d: Delegation, change: Pick<Narrowing, "term" | "to" | "by" | "at">): void {
    const value = typeof change.to === "number" ? change.to : JSON.stringify(change.to);
    const detail = { term: change.term, value };
    this.emit("delegation_narrowed", d, change.at, { actor: human(change.by), detail });
  }

  parked(d: Delegation, at: number): void {
    const { binding, decision } = d.parked ?? { binding: "ceiling", decision: "narrow" };
    this.emit("budget_parked", d, at, { detail: { binding, decision } });
  }

  superseded(d: Delegation, by: string, at: number, actor: string): void {
    const detail = { superseded_by: by };
    this.emit("delegation_superseded", d, at, { actor: human(actor), terminal_code: "superseded", detail });
  }

  expired(d: Delegation, at: number): void {
    this.emit("delegation_expired", d, at, { terminal_code: "expired" });
  }

  retracted(d: Delegation, reason: string): void {
    const by = d.retracted?.by ?? d.delegator;
    const at = d.retracted?.at ?? 0;
    const draft = { actor: human(by), terminal_code: "retracted" as const, failure_reason: "retraction" as const };
    this.emit("delegation_retracted", d, at, { ...draft, sensitive: { why: reason } });
  }
}
