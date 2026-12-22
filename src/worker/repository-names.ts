import { bindingKey } from "@/core/scm/check.ts";
import { providerRules } from "@/core/scm/naming.ts";
import type { RepoRef } from "@/core/scm/types.ts";
import { registeredRepository } from "@/worker/repository-lookup.ts";
import { createRepositoryTables } from "@/worker/repository-tables.ts";
import type { SpendSql } from "@/worker/spend.ts";

/** NamedRef is a reference a record is about to hold, beside the name the record already has for it. */
export interface NamedRef {
  ref: RepoRef;
  /** name is the record's own text: a repository, or a work item or change in one. */
  name: string;
}

/** The names a repository has had: those seen on it, and those a Start used that the provider answered with it. */
function namesOf(sql: SpendSql, ref: RepoRef): string[] | undefined {
  const found = registeredRepository(sql, ref.repo);
  if (!found?.bindings.some((b) => bindingKey(b.ref) === bindingKey(ref.binding))) return undefined;
  const { kind, instance } = ref.binding.provider;
  const seen = found.names.filter((n) => n.provider.kind === kind && n.provider.instance === instance);
  const asked = sql.exec("SELECT asked_name FROM repository_runs WHERE repo_id = ?", ref.repo).toArray();
  return [...seen.map((n) => n.name), ...asked.map((row) => String(row.asked_name))];
}

/**
 * namesProblem refuses references that are not of the repositories their record names (#250). A name belongs to a
 * repository when the registry ever recorded it for that repository, on the same provider instance, so a rename
 * refuses nothing. Give every pair of one record at once: one name may not stand for two repositories in it.
 */
export function namesProblem(sql: SpendSql, pairs: readonly NamedRef[]): string | undefined {
  createRepositoryTables(sql);
  const meant = new Map<string, string>();
  for (const { ref, name } of pairs) {
    const { repositoryKey, nameKey, label } = providerRules(ref.binding.provider);
    if (!repositoryKey) return `wboard has no rule for how ${label} names a repository`;
    const names = namesOf(sql, ref);
    if (!names) return "the registry holds no such repository and binding";
    const key = repositoryKey(name);
    if (key === undefined || !names.some((known) => nameKey(known) === key))
      return `the registry never recorded ${name} for that repository`;
    if ((meant.get(key) ?? ref.repo) !== ref.repo) return `${name} stands for two repositories in one record`;
    meant.set(key, ref.repo);
  }
  return undefined;
}
