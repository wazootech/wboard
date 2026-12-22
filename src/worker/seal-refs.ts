import { sameRef } from "@/core/scm/key.ts";
import type { SealScope } from "@/core/seal/types.ts";
import { namesProblem } from "@/worker/repository-name-check.ts";
import type { SpendSql } from "@/worker/spend.ts";

/**
 * referredScopes gives a recapture's scopes their repository references (#250). A scope's own comes first, and one that
 * differs from the replaced seal's is refused. A scope with none takes the replaced seal's only when the registry has
 * recorded the scope's name for that repository.
 */
export function referredScopes(sql: SpendSql, scopes: SealScope[], replaced: readonly SealScope[]): SealScope[] {
  return scopes.map((scope) => {
    const held = replaced.find((s) => s.repository === scope.repository)?.repositoryRef;
    if (held === undefined) return scope;
    const own = scope.repositoryRef;
    if (own !== undefined) {
      if (sameRef("repo", own, held)) return scope;
      throw new Error(`seal refused: ${scope.repository}: its repository reference is not the replaced seal's`);
    }
    return namesProblem(sql, [{ ref: held, name: scope.repository }]) ? scope : { ...scope, repositoryRef: held };
  });
}
