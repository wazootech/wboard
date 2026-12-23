import { signatureOf, termsHash, verified } from "@/core/delegation/sign.ts";
import type { Delegation, ModelTerm, Narrowing } from "@/core/delegation/types.ts";
import type { RepoId } from "@/core/scm/types.ts";
import type { EventKind } from "@/core/log/enums.ts";
import type { Actor, EventDraft } from "@/core/log/types.ts";
import { itemFields } from "@/core/scm/event-ref.ts";
import type { EventLog } from "@/worker/event-log.ts";
import { itemRef, namesKept, repoRef } from "@/worker/record-refs.ts";
import { Said } from "@/core/scm/transient.ts";

/** SYSTEM is the actor of a change nobody made by hand, such as an expiry. */
const SYSTEM: Actor = { kind: "system", profile_id: null, agent_profile_id: null };

const human = (profile: string): Actor => ({ kind: "human", profile_id: profile, agent_profile_id: null });

/** MAX_LOGGED is the log's cap on one text value. */
const MAX_LOGGED = 200;

/** checkLoggable refuses a delegation whose model allowlist cannot be logged whole, with a clear reason, before any write. */
export function checkLoggable(model: ModelTerm): void {
  if (model.allow.some((name) => name === "" || name.includes(",")))
    throw new Said("a model name is empty or holds a comma");
  if (model.allow.join(",").length > MAX_LOGGED || JSON.stringify(model).length > MAX_LOGGED)
    throw new Said(`the model allowlist is over ${MAX_LOGGED} characters; grant fewer or shorter model names`);
}

/** termDetail is who delegates and the terms as granted: what a draft and a grant both log, so the log can rebuild them. */
function termDetail(d: Delegation): EventDraft["detail"] {
  const t = d.granted;
  const detail: EventDraft["detail"] = {
    delegation_kind: d.kind,
    terms_hash: d.termsHash,
    delegator: d.delegator,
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
  detail.envelope_hash = t.envelopeHash;
  detail.sources = t.sourceHashes?.join(",") ?? null;
  return detail;
}

/** DelegationEvents appends the delegation events of #195 in the transaction of the row change they record. */
export class DelegationEvents {
  constructor(private readonly log: EventLog) {}

  /** atomically runs a store's write and its appends together, so a failed append rolls the write back. */
  atomically<T>(work: () => T): T {
    return this.log.transactionSync(work);
  }

  /** itemRef is the work item's reference for new terms: the repository the run's own row will hold. */
  itemRef(repo: RepoId | undefined, task: string) {
    return itemRef(repoRef(this.log.sql, repo), task);
  }

  /** named is a new delegation as it may be stored: without its reference, and signed again, if its name fails. */
  named(d: Delegation, key: Uint8Array): Delegation {
    const ref = d.granted.workItemRef;
    if (!ref || namesKept(this.log.sql, [{ ref: ref.repo, name: d.granted.workItem }], "delegation")) return d;
    // One whose signature is bad is left for the store to refuse, never signed here.
    if (!verified(key, d)) return d;
    const { workItemRef: _granted, ...granted } = d.granted;
    const { workItemRef: _effective, ...effective } = d.effective;
    const hash = termsHash(granted);
    return { ...d, granted, effective, termsHash: hash, signature: signatureOf(key, { ...d, termsHash: hash }) };
  }

  private emit(kind: EventKind, d: Delegation, at: number, over: Partial<EventDraft>): void {
    this.log.append({
      kind,
      actor: SYSTEM,
      subject: {
        work_item: d.granted.workItem,
        ...itemFields(d.granted.workItemRef),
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
    const over = { actor: human(d.delegator), detail: termDetail(d), definition_hash: d.granted.definitionHash };
    this.emit("delegation_draft_created", d, at, over);
  }

  confirmed(d: Delegation, by: string, at: number): void {
    this.emit("delegation_confirmed", d, at, { actor: human(by), detail: { terms_hash: d.termsHash } });
  }

  granted(d: Delegation, by: string, at: number): void {
    const over = { actor: human(by), detail: termDetail(d), definition_hash: d.granted.definitionHash };
    this.emit("delegation_granted", d, at, over);
  }

  /** narrowed logs one narrowing; `clearsPark` says it cleared the limit that bound, so a parked delegation resumes. */
  narrowed(d: Delegation, change: Pick<Narrowing, "term" | "to" | "by" | "at">, clearsPark = false): void {
    const value = typeof change.to === "number" ? change.to : JSON.stringify(change.to);
    const detail: EventDraft["detail"] = { term: change.term, value };
    if (clearsPark) detail.clears_park = true;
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
