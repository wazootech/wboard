import { sameRepository } from "@/core/scm/key.ts";
import type { CheckpointSeal, SealScope } from "@/core/seal/types.ts";
import { nameMoved, namesKept, runRepoRef } from "@/worker/record-refs.ts";
import type { SpendSql } from "@/worker/spend.ts";

/** LastingRefusal refuses a seal for a reason that trying again can't change. */
export class LastingRefusal extends Error {}

/**
 * referredScopes gives a seal's scopes their repository references (#250). A first seal takes the run's row. A later
 * one takes the replaced seal's and nothing else, and refuses a scope that names another repository than it did.
 * Either leaves it out when the name is another repository's now.
 */
export function referredScopes(
  sql: SpendSql,
  scopes: SealScope[],
  replaced: CheckpointSeal | undefined,
  run: string,
): SealScope[] {
  const first = replaced ? undefined : runRepoRef(sql, run);
  return scopes.map(({ repositoryRef: own, ...scope }) => {
    const before = replaced?.scopes.find((s) => s.repository === scope.repository)?.repositoryRef;
    if (own && before && !sameRepository(own, before))
      throw new LastingRefusal(
        `seal refused: ${scope.repository}: its repository reference is not the replaced seal's`,
      );
    const held = replaced ? before : first;
    const named = held && namesKept(sql, [{ ref: held, name: scope.repository }], "seal");
    const kept = named && !nameMoved(sql, held, scope.repository, "seal");
    return kept ? { ...scope, repositoryRef: held } : scope;
  });
}
