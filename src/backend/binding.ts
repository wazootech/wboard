import type { AdapterMeta, Capabilities } from "@/backend/contract.ts";
import { CAPABILITIES } from "@/backend/managed-agents.ts";
import type { Payer } from "@/core/spend.ts";

/**
 * Backend bindings (#92). A binding is one way to run sessions: an adapter, the harness and provider inside it, who
 * pays, and a pointer to the credential. Secrets stay in the vault; a binding only names the vault entry.
 */

/** BindingScope says whose a binding is: one person's, under their GitHub account ID, or the whole org's. */
export type BindingScope = "person" | "org";

/** CredentialKind is what a binding signs in with. `org` holds no credential of its own: the org's pays. */
export type CredentialKind = "api-key" | "org";

/** Verification is whether wboard has checked that a binding's credential works. */
export interface Verification {
  state: "unverified" | "verified" | "failed";
  /** When it was last checked, in ms since the epoch. */
  at?: number;
}

/** Health is the last reading of whether a binding's backend can start sessions. */
export interface Health {
  state: "unknown" | "healthy" | "degraded" | "down";
  at?: number;
  reason?: string;
}

/** Binding is one backend a person or the org can run sessions on. It never holds a secret value. */
export interface Binding {
  /** Unique within its scope, such as `anthropic`. */
  id: string;
  scope: BindingScope;
  /** The owner's GitHub account ID, on a person's binding. */
  owner?: number;
  /** The adapter's ID, such as `managed-agents`. */
  adapter: string;
  /** The harness inside the backend, such as `claude`. */
  harness: string;
  provider: string;
  /** The preferred model; null leaves it to the org's default. */
  model: string | null;
  payer: Payer;
  credentialKind: CredentialKind;
  /** The vault entry that holds the sealed credential, or null when the binding has none of its own. */
  credentialRef: string | null;
  verification: Verification;
  health: Health;
  capabilities: Capabilities;
  /** Fields only one adapter understands, keyed by adapter ID. */
  meta: AdapterMeta;
  updatedAt: number;
}

/** ScopeBindings is every binding in one scope, and the one that runs when nothing else is chosen (#93). */
export interface ScopeBindings {
  default: string | null;
  bindings: Binding[];
}

/** KEY_BINDING is the ID of a person's Anthropic key binding, which is also its vault entry. */
export const KEY_BINDING = "anthropic";

/** ORG_BINDING is the ID of a person's binding that runs on the org's backend, paid by the org. */
export const ORG_BINDING = "org";

const managed = (owner: number, model: string | null, now: number) => ({
  scope: "person" as const,
  owner,
  adapter: "managed-agents",
  harness: "claude",
  provider: "anthropic",
  model,
  health: { state: "unknown" as const },
  capabilities: CAPABILITIES,
  meta: {},
  updatedAt: now,
});

/** keyBinding is a person's binding for their own Anthropic key, sealed in their vault under KEY_BINDING. */
export function keyBinding(owner: number, model: string | null, now: number, verification: Verification): Binding {
  const credential = { credentialKind: "api-key" as const, credentialRef: KEY_BINDING };
  return { id: KEY_BINDING, ...managed(owner, model, now), payer: "personal", ...credential, verification };
}

/** orgPaidBinding is a person's binding that runs on the org's backend and key. */
export function orgPaidBinding(owner: number, model: string | null, now: number): Binding {
  const credential = { credentialKind: "org" as const, credentialRef: null };
  return {
    id: ORG_BINDING,
    ...managed(owner, model, now),
    payer: "org",
    ...credential,
    verification: { state: "unverified" },
  };
}
