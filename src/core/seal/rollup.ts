import { storableRepoRefProblem } from "@/core/scm/check.ts";
import type {
  CheckpointSeal,
  ScopeState,
  SealScope,
  SealSettlement,
  SettlementState,
  SettlementView,
} from "@/core/seal/types.ts";

/** CAPTURE_DEADLINE_MS is how long after a run's end a missing capture may still arrive. */
export const CAPTURE_DEADLINE_MS = 30 * 60_000;

/** RollupClock is the run's end and the time of reading. */
export interface RollupClock {
  endedAt: number;
  now: number;
}

/** rollup gives the settlement state of a run's scopes. A ready scope with a null endRef (nothing pushed) settles. */
export function rollup(scopes: readonly SealScope[], clock: RollupClock): SettlementState {
  const late = clock.now - clock.endedAt > CAPTURE_DEADLINE_MS;
  if (scopes.some((s) => s.status === "error" || (s.status === "missing" && late))) return "settlement_failed";
  if (scopes.length > 0 && scopes.every((s) => s.status === "ready")) return "evidence_settled";
  return "provider_completed";
}

/** isPartial is true when some scopes are ready and some are not. */
export function isPartial(scopes: readonly SealScope[]): boolean {
  const ready = scopes.filter((s) => s.status === "ready").length;
  return ready > 0 && ready < scopes.length;
}

/** scopeStateNow reads a scope against the branch head the caller read: a ready scope the branch moved past is stale. */
export function scopeStateNow(scope: SealScope, currentHead: string | null): ScopeState {
  if (scope.status === "ready" && currentHead !== scope.endRef) return "stale";
  return scope.status;
}

/** SettlementContext is what settlementOf needs besides the seals. */
export interface SettlementContext extends RollupClock {
  applicable: boolean;
}

/** SettlementProjection is a SealSettlement, or the bare not_applicable or pending answer. */
export type SettlementProjection = SealSettlement | { state: "not_applicable" | "pending" };

/** settlementOf projects one run's seals, using the one nothing supersedes. */
export function settlementOf(seals: readonly CheckpointSeal[], ctx: SettlementContext): SettlementProjection {
  if (!ctx.applicable) return { state: "not_applicable" satisfies SettlementView };
  const superseded = new Set(seals.map((s) => s.supersedesSealId));
  const seal = seals.filter((s) => !superseded.has(s.id)).sort((a, b) => b.capturedAt - a.capturedAt)[0];
  if (!seal) return { state: "pending" satisfies SettlementView };
  return {
    runId: seal.runId,
    sealId: seal.id,
    state: rollup(seal.scopes, ctx),
    scopes: seal.scopes.map((s) => ({ repository: s.repository, state: s.status, failure: s.failure })),
    partial: isPartial(seal.scopes),
    waiverId: null,
  };
}

/** sealProblem names the first shape rule a seal breaks, or undefined when it meets them all. */
export function sealProblem(seal: CheckpointSeal): string | undefined {
  if (seal.supersedesSealId === seal.id) return "a seal cannot supersede itself";
  if (seal.scopes.length === 0 && !seal.noScopeReason) return "empty scopes need a noScopeReason";
  for (const s of seal.scopes) {
    const at = s.repository;
    const ref = s.repositoryRef === undefined ? undefined : storableRepoRefProblem(s.repositoryRef);
    if (ref) return `${at}: ${ref}`;
    if (s.status === "ready" && s.failure) return `${at}: a ready scope has no failure`;
    if (s.status !== "ready" && !s.failure) return `${at}: a ${s.status} scope needs a failure`;
    if ((s.endRef === null) !== (s.patchIdentity === null)) return `${at}: endRef and patchIdentity go together`;
    if (s.status === "ready" && s.endRef && !s.diffBase) return `${at}: a ready scope with an endRef needs a diffBase`;
  }
  return undefined;
}
