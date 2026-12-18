import type { ProfileId } from "@/core/profile.ts";
import type { Payer } from "@/core/spend.ts";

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

/** DelegationTerms are snapshotted at grant. Granted terms are immutable; effective terms only narrow. */
export interface DelegationTerms {
  /** workItem is lower-case owner/repo#n; exactly one. */
  workItem: string;
  /** repo is the write scope: the work item's repository, nothing else. */
  repo: string;
  payer: Resolved<PayerTerm>;
  budgetCeilingCents: Resolved<number>;
  /** expiresAt is epoch ms; finite. */
  expiresAt: Resolved<number>;
  maxWriteRuns: Resolved<number>;
  bits: Resolved<PermissionBits>;
  /** model is the allowlist granted and the model picked inside it. */
  model: Resolved<{ allow: string[]; chosen: string }>;
  definitionHash: string | null;
  sourceHashes: string[] | null;
  envelopeHash: string | null;
  fallbackPayers: PayerTerm[];
  secretNames: string[];
  exitPredicate: null;
}

/** DelegationStatus is where a delegation is in its lifecycle. */
export type DelegationStatus = "draft" | "granted" | "parked" | "superseded" | "retracted" | "expired";

/** Parked says which limit bound and what decision a person owes. */
export interface Parked {
  at: number;
  binding: "ceiling" | "session-cap";
  decision: "supersede" | "narrow" | "retract";
}

/** Delegation is the accountability record. `effective` is the granted terms after every logged narrowing. */
export interface Delegation {
  id: DelegationId;
  org: string;
  status: DelegationStatus;
  /** kind is "self" for a manual Start, "spawned" for a draft confirmed on a spawn surface. */
  kind: "self" | "spawned";
  /** delegator is the accountable person who authorized the work. */
  delegator: ProfileId;
  granted: DelegationTerms;
  effective: DelegationTerms;
  /** termsHash is the hash of `granted` as shown before the click; Start echoes it back. */
  termsHash: string;
  /** signature is an HMAC over org, id, delegator, and termsHash. */
  signature: string;
  draftedAt?: number;
  grantedAt?: number;
  grantedBy?: ProfileId;
  supersedes?: DelegationId;
  supersededBy?: DelegationId;
  parked?: Parked;
  retracted?: { at: number; by: ProfileId; reason: string };
  parent: null;
  /** intentKey dedupes a double-click: the same as the run's intent key. */
  intentKey: string;
}

/** NarrowableTerm is a term an in-place narrowing may reduce. */
export type NarrowableTerm = "budgetCeilingCents" | "expiresAt" | "maxWriteRuns" | "bits" | "model";

/** Narrowing is one logged in-place reduction. */
export interface Narrowing {
  term: NarrowableTerm;
  to: unknown;
  by: ProfileId;
  at: number;
}
