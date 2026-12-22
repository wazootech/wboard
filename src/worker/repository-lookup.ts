import type { ProviderRef, RepoId } from "@/core/scm/types.ts";
import type { RegisteredRepository } from "@/worker/repository-shapes.ts";
import type { SpendSql } from "@/worker/spend.ts";

type Row = Record<string, unknown>;

const providerOf = (row: Row): ProviderRef => ({ kind: String(row.kind), instance: String(row.instance) });

/** registeredRepository reads everything the registry holds about one repository, or undefined for an unknown ID. */
export function registeredRepository(sql: SpendSql, id: RepoId): RegisteredRepository | undefined {
  const rows = (query: string) => sql.exec(query, id).toArray() as Row[];
  const found = rows("SELECT created_at, provider_created_at FROM repositories WHERE id = ?")[0];
  if (!found) return undefined;
  const bindings = rows("SELECT * FROM repository_bindings WHERE repo_id = ? ORDER BY bound_at");
  const names = rows("SELECT * FROM repository_names WHERE repo_id = ? ORDER BY seq");
  return {
    id,
    createdAt: Number(found.created_at),
    providerCreatedAt: found.provider_created_at === null ? null : Number(found.provider_created_at),
    bindings: bindings.map((b) => ({
      ref: { provider: providerOf(b), id: String(b.binding_id) },
      boundAt: Number(b.bound_at),
    })),
    names: names.map((n) => ({
      provider: providerOf(n),
      name: String(n.name),
      firstSeen: Number(n.first_seen),
      lastSeen: Number(n.last_seen),
    })),
  };
}
