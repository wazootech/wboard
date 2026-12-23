import type { Delegation, DelegationStatus, NarrowableTerm } from "@/core/delegation/types.ts";
import { Said } from "@/core/scm/transient.ts";

/** OPEN is the statuses that can still take a narrowing, a park, a retraction, or a supersession. */
export const OPEN: DelegationStatus[] = ["granted", "parked"];

/** NARROWABLE is the terms that narrow in place; every other term needs a superseding delegation. */
export const NARROWABLE: NarrowableTerm[] = ["budgetCeilingCents", "expiresAt", "maxWriteRuns", "bits", "model"];

/** MAX_REASON is the log's cap on one text value, which a retraction reason must fit. */
const MAX_REASON = 200;

/** fresh is a delegation as a person signed it: effective terms are the granted ones and no later state is carried in. */
export function fresh(d: Delegation): Delegation {
  const out: Delegation = { ...d, effective: d.granted };
  for (const field of ["parked", "retracted", "supersededBy", "draftedAt", "grantedAt", "grantedBy"] as const)
    delete out[field];
  return out;
}

/** openFor is the open delegation among a work item's `all`, if any. */
export function openFor(all: Delegation[]): Delegation | undefined {
  return all.find((d) => OPEN.includes(d.status));
}

/** checkSingleOpen throws when the work item already has an open delegation that `next` does not supersede. */
export function checkSingleOpen(all: Delegation[], next: Delegation): void {
  const open = all.find((d) => OPEN.includes(d.status) && d.id !== next.id);
  if (open && next.supersedes !== open.id)
    throw new Said(
      `the work item already has an open delegation (${open.id}, granted as ${open.granted.workItem}); ` +
        "start with new terms to supersede it",
    );
}

/** narrowedCopy is `d` with new effective terms. A parked one resumes only when the narrowing cleared its binding limit. */
export function narrowedCopy(d: Delegation, effective: Delegation["effective"], clearsBinding: boolean): Delegation {
  const next: Delegation = { ...d, effective };
  if (clearsBinding && d.status === "parked") {
    next.status = "granted";
    delete next.parked;
  }
  return next;
}

/** retractedCopy is `d` retracted by `by` at `at`. A reason is required, and one over the log's cap is cut to fit. */
export function retractedCopy(d: Delegation, by: string, reason: string, at: number): Delegation {
  if (typeof reason !== "string" || reason.trim() === "") throw new Said("a retraction needs a reason");
  const retracted = { at, by: by as Delegation["delegator"], reason: reason.slice(0, MAX_REASON) };
  return { ...d, status: "retracted", retracted };
}

/** cannotRetract says why a delegation of `status` cannot be retracted. The board's Stop reads "approval already withdrawn" (#537). */
export function cannotRetract(status: Delegation["status"]): string {
  const why = status === "retracted" ? "approval already withdrawn" : `this delegation is ${status}`;
  return `${why}, so it cannot be retracted`;
}
