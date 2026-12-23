import type { FactoryStamp } from "@/core/definition/types.ts";
import type { FailureReason } from "@/core/log/enums.ts";
import type { ProfileId } from "@/core/profile.ts";
import type { WorkItemRef } from "@/core/scm/types.ts";
import type { Payer } from "@/core/spend.ts";

export type { ProfileId };

/** DelegationId is `dlg_<uuid>`. Presenting it externally authorizes nothing. */
export type DelegationId = `dlg_${string}`;

/** PermissionBits are the stored terms; presets are names for exact bit sets. */
export interface PermissionBits {
  edit: boolean;
  shell: boolean;
  network: boolean;
  externalWrite: boolean;
  merge: boolean;
}

/** Preset names an exact PermissionBits set. */
export type Preset = "observe" | "edit" | "supervised" | "autonomous";

/** Layer is the cascade layer a resolved term came from. */
export type Layer = "org-policy" | "shipped-default" | "person" | "one-run";

/** Resolved pairs a term's value with the layer it came from. */
export interface Resolved<T> {
  value: T;
  layer: Layer;
}

/** PayerTerm is who pays, whose payer it is, and the logged approval when it leaves org-paid. */
export interface PayerTerm {
  payer: Payer;
  owner: ProfileId | "org";
  /** approval exists only when payer leaves org-paid: who approved and why. */
  approval?: { by: ProfileId; at: number; reason: string };
}

/** ModelTerm is the allowlist granted and the model picked inside it. */
export interface ModelTerm {
  allow: string[];
  chosen: string;
}

/** DelegationTerms are snapshotted at grant. Granted terms are immutable; effective terms only narrow. */
export interface DelegationTerms {
  /** workItem is lower-case owner/repo#n; exactly one. */
  workItem: string;
  /** workItemRef is `workItem`, and so `repo`, by reference (#250). In the terms hash only when present. */
  workItemRef?: WorkItemRef;
  /** repo is the write scope: the work item's repository, nothing else. */
  repo: string;
  payer: Resolved<PayerTerm>;
  budgetCeilingCents: Resolved<number>;
  /** expiresAt is epoch ms; finite. */
  expiresAt: Resolved<number>;
  /** maxWriteRuns is the write-run cap; #193 counts against it. */
  maxWriteRuns: Resolved<number>;
  bits: Resolved<PermissionBits>;
  /** model is the allowlist and chosen model; structured model identity is a later slice. */
  model: Resolved<ModelTerm>;
  // Reserved shapes, always null or empty until the slices that own them land.
  definitionHash: string | null;
  sourceHashes: string[] | null;
  envelopeHash: string | null;
  /** factory names the repository factory that governed the grant; absent when none did (#33). */
  factory?: FactoryStamp;
  /** noFactory says the work item's repository had no factory at grant; absent when that is not known. */
  noFactory?: true;
  fallbackPayers: PayerTerm[];
  secretNames: string[];
  exitPredicate: null;
}

/** DelegationStatus is one state of the lifecycle. */
export type DelegationStatus = "draft" | "granted" | "parked" | "superseded" | "retracted" | "expired";

/** Parked is a delegation's park record: which limit bound and what a person must decide. */
export interface Parked {
  at: number;
  binding: "ceiling" | "session-cap" | "write-runs";
  decision: "supersede" | "narrow" | "retract";
}

/** Delegation is the accountability record. `effective` is `granted` after every logged narrowing. */
export interface Delegation {
  id: DelegationId;
  org: string;
  status: DelegationStatus;
  /** kind is "self" for manual Start and "spawned" for a draft confirmed on a spawn surface. */
  kind: "self" | "spawned";
  delegator: ProfileId;
  granted: DelegationTerms;
  effective: DelegationTerms;
  /** termsHash is the hash of `granted` as shown before the click; Start echoes it back. */
  termsHash: string;
  /** signature is an HMAC over org, id, delegator, termsHash. */
  signature: string;
  draftedAt?: number;
  grantedAt?: number;
  grantedBy?: ProfileId;
  supersedes?: DelegationId;
  supersededBy?: DelegationId;
  parked?: Parked;
  retracted?: { at: number; by: ProfileId; reason: string };
  /** parent is null until coordinator children land. */
  parent: null;
  /** intentKey dedupes a double-click: same as the run's intent key. */
  intentKey: string;
}

/** NarrowableTerm is a term that can narrow in place; every other term needs a superseding delegation. */
export type NarrowableTerm = "budgetCeilingCents" | "expiresAt" | "maxWriteRuns" | "bits" | "model";

/** Narrowing is one logged in-place reduction. */
export interface Narrowing {
  term: NarrowableTerm;
  from: unknown;
  to: unknown;
  by: ProfileId;
  at: number;
}

/** MergeRefusal is why a delegation does not let wboard merge what was written under it (#438). */
export type MergeRefusal =
  | "no_writer"
  | "no_delegation"
  | "unreadable"
  | "retracted"
  | "expired"
  | "superseded"
  | "not_granted"
  | "other_work_item"
  | "narrowed"
  | "no_merge"
  | "definition";

/** DelegationSpend is total cost per authorized unit of work, as one query returns it. */
export interface DelegationSpend {
  delegation: DelegationId;
  ceilingCents: number;
  /** settledCents is ended runs' actual cost, failed runs included. */
  settledCents: number;
  /** reservedCents is live runs' caps. */
  reservedCents: number;
  /** remainingCents is ceiling - settled - reserved, floor 0. */
  remainingCents: number;
  /** unknownRuns counts ended runs with no usage reading; a cloud run that started counts at its cap. */
  unknownRuns: number;
  runs: number;
  /** writeRuns counts rows with no review: write runs counted against the maximum; the fixer share is a read, not a second cap. */
  writeRuns: number;
  /** fixerRuns counts rows that fix a pull request; they are inside writeRuns. */
  fixerRuns: number;
  /** retries links each retry to the run it follows, with that run's termination reason (#301). */
  retries: RetryLink[];
}

/** RetryLink is one retry: the run, the run it follows, and why that one ended (derived on read, null if it completed or ended with no recorded cause). */
export interface RetryLink {
  run: string;
  retryOf: string;
  reason: FailureReason | null;
  /** ended is the predecessor's final state, so a null reason reads as completed or as failed with no cause. */
  ended: string | null;
}
