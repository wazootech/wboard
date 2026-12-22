import type { Delegation, DelegationId, DelegationStatus, Parked, PermissionBits } from "@/core/delegation/types.ts";
import type { ReadEvent } from "@/core/log/types.ts";
import { type ItemFields, itemFields, pickItemFields } from "@/core/scm/event-ref.ts";

/**
 * Projection is what the log alone knows of a delegation, and what its cached row must agree with. It holds every
 * logged field. The log never holds the signature, the intent key, a retraction reason, a payer's owner or approval,
 * or a term's layer, so those are not here.
 */
export interface Projection {
  status: DelegationStatus;
  kind: Delegation["kind"];
  delegator: string;
  workItem: string;
  /** item is the reference as the log holds it, when the delegation has one. */
  item?: Partial<ItemFields>;
  repo: string;
  payer: string;
  termsHash: string;
  budgetCeilingCents: number;
  expiresAt: number;
  maxWriteRuns: number;
  bits: PermissionBits;
  model: { allow: string[]; chosen: string };
  draftedAt?: number;
  grantedAt?: number;
  grantedBy?: string;
  supersedes?: string;
  supersededBy?: string;
  parked?: Parked;
  retractedBy?: string;
  retractedAt?: number;
}

/** projectionOf reads the same fields from a live delegation, for comparison with a rebuild. */
export function projectionOf(d: Delegation): Projection {
  const e = d.effective;
  const out: Projection = {
    status: d.status,
    kind: d.kind,
    delegator: d.delegator,
    workItem: d.granted.workItem,
    repo: d.granted.repo,
    payer: d.granted.payer.value.payer,
    termsHash: d.termsHash,
    budgetCeilingCents: e.budgetCeilingCents.value,
    expiresAt: e.expiresAt.value,
    maxWriteRuns: e.maxWriteRuns.value,
    bits: e.bits.value,
    model: e.model.value,
  };
  if (d.granted.workItemRef !== undefined) out.item = itemFields(d.granted.workItemRef);
  if (d.draftedAt !== undefined) out.draftedAt = d.draftedAt;
  if (d.grantedAt !== undefined) out.grantedAt = d.grantedAt;
  if (d.grantedBy) out.grantedBy = d.grantedBy;
  if (d.supersedes) out.supersedes = d.supersedes;
  if (d.supersededBy) out.supersededBy = d.supersededBy;
  if (d.parked) out.parked = d.parked;
  if (d.retracted) Object.assign(out, { retractedBy: d.retracted.by, retractedAt: d.retracted.at });
  return out;
}

/** fromTerms reads a draft's or a grant's logged terms. */
function fromTerms(event: ReadEvent, status: DelegationStatus): Projection {
  const d = event.detail;
  const models = String(d.models);
  const out: Projection = {
    status,
    kind: d.delegation_kind as Delegation["kind"],
    delegator: String(d.delegator),
    workItem: String(event.subject.work_item),
    repo: String(d.repo),
    payer: String(d.payer),
    termsHash: String(d.terms_hash),
    budgetCeilingCents: Number(d.budget_cents),
    expiresAt: Number(d.expires_at),
    maxWriteRuns: Number(d.max_write_runs),
    bits: JSON.parse(String(d.bits)) as PermissionBits,
    model: { allow: models === "" ? [] : models.split(","), chosen: String(d.model) },
  };
  const item = pickItemFields(event.subject);
  if (Object.keys(item).length > 0) out.item = item;
  if (typeof d.supersedes === "string") out.supersedes = d.supersedes;
  return out;
}

function narrowed(into: Projection, event: ReadEvent): void {
  const { term, value, clears_park } = event.detail;
  if (term === "bits" || term === "model") Object.assign(into, { [String(term)]: JSON.parse(String(value)) });
  else Object.assign(into, { [String(term)]: Number(value) });
  if (into.status === "parked" && clears_park === true) {
    into.status = "granted";
    delete into.parked;
  }
}

function granted(prior: Projection | undefined, event: ReadEvent): Projection {
  const out = fromTerms(event, "granted");
  if (prior?.draftedAt !== undefined) out.draftedAt = prior.draftedAt;
  out.grantedAt = event.observed_at;
  if (event.actor.profile_id) out.grantedBy = event.actor.profile_id;
  return out;
}

/** project rebuilds every delegation's state from events alone: drafts, grants, narrowings, parks, and endings. */
export function project(events: ReadEvent[]): Record<DelegationId, Projection> {
  const out: Record<string, Projection> = {};
  for (const event of events) {
    const id = event.subject.delegation_id;
    if (!id) continue;
    const at = out[id];
    if (event.kind === "delegation_draft_created")
      out[id] = { ...fromTerms(event, "draft"), draftedAt: event.observed_at };
    else if (event.kind === "delegation_granted") out[id] = granted(at, event);
    else if (!at) continue;
    else if (event.kind === "delegation_narrowed") narrowed(at, event);
    else if (event.kind === "budget_parked")
      Object.assign(at, {
        status: "parked",
        parked: { at: event.observed_at, binding: event.detail.binding, decision: event.detail.decision },
      });
    else if (event.kind === "delegation_superseded")
      Object.assign(at, { status: "superseded", supersededBy: event.detail.superseded_by });
    else if (event.kind === "delegation_expired") at.status = "expired";
    else if (event.kind === "delegation_retracted")
      Object.assign(at, { status: "retracted", retractedBy: event.actor.profile_id, retractedAt: event.observed_at });
  }
  return out as Record<DelegationId, Projection>;
}
