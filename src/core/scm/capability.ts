import { providerProblem } from "@/core/scm/check.ts";
import type { ProviderRef } from "@/core/scm/types.ts";

/** READ_CAPABILITIES are the things a provider can tell wboard. */
export const READ_CAPABILITIES = [
  "work_items",
  "changes",
  "patches",
  "checks",
  "reviews",
  "mergeability",
  "identity",
  "events",
] as const;

/** WRITE_CAPABILITIES are the things wboard may ask a provider to do, each granted on its own. */
export const WRITE_CAPABILITIES = [
  "assign",
  "push_branch",
  "open_change",
  "update_change",
  "comment",
  "merge",
] as const;

/** ReadCapability is one of READ_CAPABILITIES. */
export type ReadCapability = (typeof READ_CAPABILITIES)[number];

/** WriteCapability is one of WRITE_CAPABILITIES. */
export type WriteCapability = (typeof WRITE_CAPABILITIES)[number];

/** Capability is any read or write capability. */
export type Capability = ReadCapability | WriteCapability;

/** CAPABILITIES is every capability, read then write. */
export const CAPABILITIES: readonly Capability[] = [...READ_CAPABILITIES, ...WRITE_CAPABILITIES];

/** ProviderProfile is a provider's own statement of what it has and what it lacks. Every capability is in exactly one. */
export interface ProviderProfile {
  provider: ProviderRef;
  has: Capability[];
  /** lacks maps each missing capability to why, in a sentence a person can read. */
  lacks: Partial<Record<Capability, string>>;
}

function isCapability(v: unknown): v is Capability {
  return typeof v === "string" && (CAPABILITIES as readonly string[]).includes(v);
}

function listProblem(has: unknown[], lacks: Record<string, unknown>): string | undefined {
  for (const c of [...has, ...Object.keys(lacks)]) {
    if (!isCapability(c)) return `profile names an unknown capability ${String(c)}`;
  }
  for (const c of CAPABILITIES) {
    const inHas = has.filter((h) => h === c).length;
    const inLacks = Object.hasOwn(lacks, c);
    if (inHas > 1) return `profile both has and lacks ${c}`;
    if (inHas === 1 && inLacks) return `profile both has and lacks ${c}`;
    if (inHas === 0 && !inLacks) return `profile does not say whether it has ${c}`;
    const reason = lacks[c];
    if (inLacks && (typeof reason !== "string" || reason.trim() === "")) return `profile lacks ${c} without a reason`;
  }
  return undefined;
}

/** profileProblem returns why a profile is refused, or undefined. Reasons begin `profile ...`. */
export function profileProblem(v: unknown): string | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return "profile is not an object";
  const p = v as Record<string, unknown>;
  const provider = providerProblem(p.provider);
  if (provider) return `profile has a bad provider: ${provider}`;
  const lacks = p.lacks;
  if (!Array.isArray(p.has) || typeof lacks !== "object" || lacks === null || Array.isArray(lacks)) {
    return "profile is not an object";
  }
  return listProblem(p.has, lacks as Record<string, unknown>);
}

/** hasCapability is true only when the profile lists the capability in `has`. */
export function hasCapability(profile: ProviderProfile, capability: Capability): boolean {
  return profile.has.includes(capability);
}

/** lackReason is the profile's reason for a missing capability, or "not declared" when it has none. */
export function lackReason(profile: ProviderProfile, capability: Capability): string {
  return profile.lacks[capability] ?? "not declared";
}

/** CapabilityError is thrown by a provider method whose capability the provider lacks, for methods that return no Fact. */
export class CapabilityError extends Error {
  constructor(
    readonly capability: Capability,
    reason: string,
  ) {
    super(`provider lacks ${capability}: ${reason}`);
    this.name = "CapabilityError";
  }
}
