import type { RunRecord } from "@/core/run.ts";
import { CAPTURE_DEADLINE_MS, settlementOf } from "@/core/seal/rollup.ts";
import type { CheckpointSeal } from "@/core/seal/types.ts";
import type { Internal } from "@/worker/internal.ts";

/** EvidenceStart is what the writer's evidence says about starting its reviewer: go, wait for the seal, or fail with a reason. */
export interface EvidenceStart {
  /** wait is true while the seal is unsettled; nothing is reserved. */
  wait: boolean;
  /** failed is the reason to reserve a failed review, when the settlement failed. */
  failed?: string;
}

/** failureOf names the scope failure of a seal that did not settle, or "unknown". */
function failureOf(seals: readonly CheckpointSeal[]): string {
  const latest = seals.at(-1);
  return latest?.scopes.find((s) => s.failure)?.failure ?? "unknown";
}

/**
 * evidenceStart reads the writer's settlement before its reviewer starts (#312). Settled evidence, or a run with no seal
 * facts (a legacy run, a pre-release run, an org with seals off), starts. A seal still pending or only provider-complete
 * waits: nothing is reserved, so the next sweep finds the writer again. A failed settlement fails the review for a person.
 */
export async function evidenceStart(internal: Internal, writer: RunRecord, now: number): Promise<EvidenceStart> {
  if (!internal.sealsFor || !internal.sealsSince) return { wait: false };
  const ended = writer.endedAt;
  const applicable = !writer.legacy && !writer.review && ended !== undefined && ended >= (await internal.sealsSince());
  const seals = await internal.sealsFor(writer.id);
  const { state } = settlementOf(seals, { applicable, endedAt: ended ?? now, now });
  if (state === "pending" && applicable && seals.length === 0 && now - (ended ?? now) > CAPTURE_DEADLINE_MS * 2) {
    return { wait: false, failed: "evidence unsettled (never sealed), so a person reviews" };
  }
  if (state === "pending" || state === "provider_completed") return { wait: true };
  if (state !== "settlement_failed") return { wait: false };
  return { wait: false, failed: `evidence unsettled (${failureOf(seals)}), so a person reviews` };
}
