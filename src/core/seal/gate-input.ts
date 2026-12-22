import { rollup, scopeStateNow } from "@/core/seal/rollup.ts";
import type { CheckpointSeal, SettlementView } from "@/core/seal/types.ts";
import { type SettlementWaiver, waiverCovers } from "@/core/seal/waiver.ts";

/** GateSettlement is what the merge gate reads of a writer's seals (#312). */
export interface GateSettlement {
  /** state is the settlement of the seal read; not_applicable when the run has no seal at all. */
  state: SettlementView;
  /** unsettled names each repository whose scope is not ready, or stale against the head. */
  unsettled: string[];
  /** bound is true when a seal's scope ends at the reviewed head. Until #199 binds by patch identity, head is the bind. */
  bound: boolean;
  /** waiverId is the ID of the verified waiver that covers this seal and the live patch, or null. */
  waiverId?: string | null;
  /** waived is true when that waiver lets the evidence gate pass an unsettled seal. */
  waived?: boolean;
}

/** WaiverInput is a run's waivers, already verified, and the live patch they must bind to. */
export interface WaiverInput {
  waivers: readonly SettlementWaiver[];
  /** patchIdentity is the live patch identity; null matches no waiver. */
  patchIdentity: string | null;
}

/** sealAt is the seal the gate reads at a head: the one nothing supersedes that ends there, else the latest. */
export function sealAt(seals: readonly CheckpointSeal[], head: string): CheckpointSeal | undefined {
  const superseded = new Set(seals.map((s) => s.supersedesSealId));
  const live = seals.filter((s) => !superseded.has(s.id)).sort((a, b) => b.capturedAt - a.capturedAt);
  return live.find((s) => s.scopes.some((scope) => scope.endRef === head)) ?? live[0];
}

/**
 * settlementFor reads a run's seals for the gate against the reviewed head: the seal nothing supersedes whose scope
 * ends at the head, or, with none, the latest seal, unbound. No seals at all is not_applicable. A verified waiver that
 * covers the seal, every unsettled scope and the live patch marks it waived.
 */
export function settlementFor(
  seals: readonly CheckpointSeal[],
  head: string,
  now: number,
  waiverInput?: WaiverInput,
): GateSettlement {
  const seal = sealAt(seals, head);
  const unsettled = seal ? seal.scopes.filter((s) => scopeStateNow(s, head) !== "ready").map((s) => s.repository) : [];
  const target = { sealId: seal?.id ?? null, unsettled, patchIdentity: waiverInput?.patchIdentity ?? null };
  const found = waiverInput?.waivers.find((w) => waiverCovers(w, target, now));
  const used = (settled: boolean) => (found && !settled ? { waiverId: found.id, waived: true } : {});
  if (!seal) return { state: "not_applicable", unsettled: [], bound: false, ...used(false) };
  const state = rollup(seal.scopes, { endedAt: seal.capturedAt, now });
  const bound = seal.scopes.some((scope) => scope.endRef === head);
  return { state, unsettled, bound, ...used(state === "evidence_settled" && bound && unsettled.length === 0) };
}
