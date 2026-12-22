import { sealAt } from "@/core/seal/gate-input.ts";
import { rollup } from "@/core/seal/rollup.ts";
import type { CheckpointSeal } from "@/core/seal/types.ts";
import { type SettlementWaiver, toSealWaiver, waiverCovers } from "@/core/seal/waiver.ts";
import type { VerdictFacts } from "@/core/verdict/gate.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";

/** Proof is the evidence half of VerdictFacts, and the ID of the waiver it rests on, when the seal alone does not. */
export type Proof = Pick<VerdictFacts, "settlement" | "seal" | "waiver"> & { waiverId?: string };

/** ProofInput is the writer's seals and verified waivers, and what they are judged against. */
export interface ProofInput {
  seals: readonly CheckpointSeal[];
  waivers: readonly SettlementWaiver[];
  record: VerdictRecord;
  head: string;
  identity: string | null;
  now: number;
}

/**
 * evidenceFor reads the seal a verdict names, bound by patch identity and not by head (#326); a superseded or unknown
 * one proves nothing. A provisional verdict has no named seal: its run's latest one is read only so a waiver can cover it.
 */
export function evidenceFor({ seals, waivers, record, head, identity, now }: ProofInput): Proof {
  const replaced = new Set(seals.map((s) => s.supersedesSealId));
  const named = record.checkpointId;
  const seal = named === null ? sealAt(seals, head) : seals.find((s) => s.id === named && !replaced.has(s.id));
  if (named !== null && !seal) return {};
  const unsettled = (seal?.scopes ?? [])
    .filter((s) => s.status !== "ready" || s.patchIdentity !== identity)
    .map((s) => s.repository);
  const state = seal ? rollup(seal.scopes, { endedAt: seal.capturedAt, now }) : "not_applicable";
  const target = { sealId: seal?.id ?? null, unsettled, patchIdentity: identity };
  const waiver = waivers.find((w) => waiverCovers(w, target, now));
  const settled = named !== null && state === "evidence_settled" && unsettled.length === 0;
  // v1 writes one scope per seal; a seal of any other shape has no identity to bind by.
  const bound = seal?.scopes.length === 1 ? (seal.scopes[0]?.patchIdentity ?? null) : null;
  return {
    settlement: { state, unsettled, bound: !!seal },
    ...(seal && named !== null && { seal: { id: seal.id, patchIdentity: bound } }),
    ...(waiver && { waiver: toSealWaiver(waiver) }),
    ...(waiver && !settled && { waiverId: waiver.id }),
  };
}
