import { sameRepository } from "@/core/scm/key.ts";
import type { RepoRef } from "@/core/scm/types.ts";
import { type SettlementWaiver, signWaiver } from "@/core/seal/waiver.ts";
import { nameMoved, namesKept, runRepoRef } from "@/worker/record-refs.ts";
import type { SpendSql } from "@/worker/spend.ts";

/**
 * scopeRefsOf is a waiver's scopes by reference, from the row of its run: one for each name, or none at all. There are
 * none when another repository has taken one of the names, since the head and patch it signs are read by name.
 */
export function scopeRefsOf(sql: SpendSql, run: string, names: readonly string[]): { scopeRefs?: RepoRef[] } {
  const repo = runRepoRef(sql, run);
  if (!repo) return {};
  const pairs = names.map((name) => ({ ref: repo, name }));
  const holds = namesKept(sql, pairs, "waiver") && !names.some((name) => nameMoved(sql, repo, name, "waiver"));
  return holds ? { scopeRefs: names.map(() => repo) } : {};
}

/** ownRefs is a signed waiver as it may be stored: signed again without references that are not its run's. */
export function ownRefs(sql: SpendSql, key: Uint8Array, waiver: SettlementWaiver): SettlementWaiver {
  const { scopeRefs, signature: _signature, ...unsigned } = waiver;
  if (!scopeRefs) return waiver;
  const own = scopeRefsOf(sql, waiver.runId, waiver.scopes).scopeRefs;
  if (own && scopeRefs.every((ref, i) => sameRepository(ref, own[i]!))) return waiver;
  console.warn("wboard: a waiver is written without references that are not its run's");
  // `record` has refused a waiver with no reason, so both are there.
  return signWaiver(key, { ...unsigned, why: waiver.why!, whySalt: waiver.whySalt! });
}
