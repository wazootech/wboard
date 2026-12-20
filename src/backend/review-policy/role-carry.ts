import type { StartSpec } from "@/backend/contract.ts";
import type { FactoryRoleRef, RunRecord } from "@/core/run.ts";

/** roleInstructions is the instructions a spec carries for a factory role, so the host delivers its worker file. */
export const roleInstructions = (role: FactoryRoleRef): NonNullable<StartSpec["instructions"]> => ({
  role: role.name,
  commit: role.sha,
  hash: role.promptHash,
});

/**
 * carriedRole is what a writer's fixer inherits from the writer's factory role: the record's reference and the spec's
 * instructions. A reviewer takes neither. Both are empty when the writer ran without a role.
 */
export function carriedRole(writer: RunRecord): {
  record: { factoryRole?: FactoryRoleRef };
  spec: Pick<StartSpec, "instructions">;
} {
  const role = writer.factoryRole;
  if (!role) return { record: {}, spec: {} };
  return { record: { factoryRole: role }, spec: { instructions: roleInstructions(role) } };
}
