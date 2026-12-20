import { rollup, scopeStateNow } from "@/core/seal/rollup.ts";
import type { CheckpointSeal, SettlementView } from "@/core/seal/types.ts";

/** GateSettlement is what the merge gate reads of a writer's seals (#312). */
export interface GateSettlement {
  /** state is the settlement of the seal read; not_applicable when the run has no seal at all. */
  state: SettlementView;
  /** unsettled names each repository whose scope is not ready, or stale against the head. */
  unsettled: string[];
  /** bound is true when a seal's scope ends at the reviewed head. Until #199 binds by patch identity, head is the bind. */
  bound: boolean;
}

/**
 * settlementFor reads a run's seals for the gate against the reviewed head: the seal nothing supersedes whose scope
 * ends at the head, or, with none, the latest seal, unbound. No seals at all is not_applicable.
 */
export function settlementFor(seals: readonly CheckpointSeal[], head: string, now: number): GateSettlement {
  const superseded = new Set(seals.map((s) => s.supersedesSealId));
  const live = seals.filter((s) => !superseded.has(s.id)).sort((a, b) => b.capturedAt - a.capturedAt);
  const atHead = live.find((s) => s.scopes.some((scope) => scope.endRef === head));
  const seal = atHead ?? live[0];
  if (!seal) return { state: "not_applicable", unsettled: [], bound: false };
  const unsettled = seal.scopes.filter((s) => scopeStateNow(s, head) !== "ready").map((s) => s.repository);
  return { state: rollup(seal.scopes, { endedAt: seal.capturedAt, now }), unsettled, bound: atHead !== undefined };
}
