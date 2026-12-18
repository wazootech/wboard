import type { Delegation, DelegationId, DelegationStatus, PermissionBits } from "@/core/delegation/types.ts";

type Parked = NonNullable<Delegation["parked"]>;
import type { ReadEvent } from "@/core/log/types.ts";

/** Projection is what the log alone knows of a delegation, and what its cached row must agree with. */
export interface Projection {
  status: DelegationStatus;
  delegator: string | null;
  supersedes?: string;
  supersededBy?: string;
  budgetCeilingCents: number;
  expiresAt: number;
  maxWriteRuns: number;
  bits: PermissionBits;
  model: { allow: string[]; chosen: string };
  parked?: Parked;
  retractedBy?: string;
  retractedAt?: number;
}

/** projectionOf reads the same fields from a live delegation, for comparison with a rebuild. */
export function projectionOf(d: Delegation): Projection {
  const e = d.effective;
  const out: Projection = {
    status: d.status,
    delegator: d.delegator,
    budgetCeilingCents: e.budgetCeilingCents.value,
    expiresAt: e.expiresAt.value,
    maxWriteRuns: e.maxWriteRuns.value,
    bits: e.bits.value,
    model: e.model.value,
  };
  if (d.supersedes) out.supersedes = d.supersedes;
  if (d.supersededBy) out.supersededBy = d.supersededBy;
  if (d.parked) out.parked = d.parked;
  if (d.retracted) Object.assign(out, { retractedBy: d.retracted.by, retractedAt: d.retracted.at });
  return out;
}

function granted(event: ReadEvent): Projection {
  const d = event.detail;
  const out: Projection = {
    status: "granted",
    delegator: event.actor.profile_id,
    budgetCeilingCents: Number(d.budget_cents),
    expiresAt: Number(d.expires_at),
    maxWriteRuns: Number(d.max_write_runs),
    bits: JSON.parse(String(d.bits)) as PermissionBits,
    model: { allow: String(d.models).split(","), chosen: String(d.model) },
  };
  if (typeof d.supersedes === "string") out.supersedes = d.supersedes;
  return out;
}

function narrowed(into: Projection, event: ReadEvent): void {
  const { term, value } = event.detail;
  if (term === "bits" || term === "model") Object.assign(into, { [String(term)]: JSON.parse(String(value)) });
  else Object.assign(into, { [String(term)]: Number(value) });
  if (into.status === "parked") {
    into.status = "granted";
    delete into.parked;
  }
}

/** project rebuilds every delegation's state from events alone. Draft events carry no terms, so a draft shows only after its grant. */
export function project(events: ReadEvent[]): Record<DelegationId, Projection> {
  const out: Record<string, Projection> = {};
  for (const event of events) {
    const id = event.subject.delegation_id;
    if (!id) continue;
    const at = out[id];
    if (event.kind === "delegation_granted") out[id] = granted(event);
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
