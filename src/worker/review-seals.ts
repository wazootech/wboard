import type { ReviewFacts } from "@/backend/review-policy/facts.ts";
import type { RunRecord } from "@/core/run.ts";
import { settlementFor } from "@/core/seal/gate-input.ts";
import type { SyncDeps } from "@/worker/cloud-sync.ts";

/** Reading is the facts wboard read, or why it could not. */
export type Reading = { facts: ReviewFacts } | { error: unknown };

/**
 * withSeals adds how the writer's seals stand at the reviewed head (#312), and which signed waivers cover them (#314).
 * Without seals the gate sees none and refuses.
 */
export async function withSeals(deps: SyncDeps, reviewer: RunRecord, reading: Reading): Promise<Reading> {
  const writer = reviewer.review?.writer;
  if ("error" in reading || !writer || !deps.internal.sealsFor) return reading;
  // A failed read of the seals propagates: the review stays unclaimed and a later sweep reads again.
  const seals = await deps.internal.sealsFor(writer);
  const waivers = (await deps.internal.waiversFor?.(writer)) ?? [];
  const input = { waivers, patchIdentity: reading.facts.patchIdentity ?? null };
  return { facts: { ...reading.facts, settlement: settlementFor(seals, reading.facts.head, deps.now(), input) } };
}
