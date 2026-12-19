/** RunId names one run; until the run registry carries its own scheme it is the session ID. */
export type RunId = `ws_${string}`;

/** VerdictId names one verdict record. */
export type VerdictId = `vrd_${string}`;

/** AgentProfileId is the deterministic `role:vendor:family:slug:harness` string of an agent profile. */
export type AgentProfileId = string & { readonly __brand: "AgentProfileId" };

/** AgentProfileParts are the five pieces of an agent profile. */
export interface AgentProfileParts {
  role: string;
  vendor: string;
  family: string;
  slug: string;
  harness: string;
}

/** agentProfileParts splits an agent profile ID into its parts, or returns undefined when it is not five. */
export function agentProfileParts(id: AgentProfileId): AgentProfileParts | undefined {
  const [role, vendor, family, slug, harness, ...rest] = id.split(":");
  if (!harness || rest.length > 0) return undefined;
  return { role, vendor, family, slug, harness };
}

/** agentProfileOf joins the parts as `role:vendor:family:slug:harness`, so the same parts give the same ID. */
export function agentProfileOf(parts: AgentProfileParts): AgentProfileId {
  const { role, vendor, family, slug, harness } = parts;
  for (const part of [role, vendor, family, slug, harness]) {
    if (part === "" || part.includes(":")) throw new Error("an agent profile part is non-empty and has no colon");
  }
  return `${role}:${vendor}:${family}:${slug}:${harness}` as AgentProfileId;
}
