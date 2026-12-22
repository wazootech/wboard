import { parseTask } from "@/backend/managed-agents-map.ts";
import { readerFor } from "@/backend/review-policy/reader-for.ts";
import { readFacts, type ReviewFacts } from "@/backend/review-policy/facts.ts";
import type { ReviewSettings } from "@/backend/review-policy/reviewer.ts";
import type { RunRecord } from "@/core/run.ts";
import { settlementFor } from "@/core/seal/gate-input.ts";
import type { SyncDeps } from "@/worker/cloud-sync.ts";

/** Reading is the facts wboard read, or why it could not. */
export type Reading = { facts: ReviewFacts } | { error: unknown };

/**
 * readFor reads the facts with a read-only App token when the App is set (#183), else with the org's merge credential
 * when there is one, else the read-only token. A failure to get a token is a failed read, retried when transient.
 */
export async function readFor(settings: ReviewSettings, reviewer: RunRecord): Promise<Reading> {
  const review = reviewer.review;
  if (!review) return { error: new Error("not a review") };
  const ref = parseTask(reviewer.task);
  return readerFor(settings, ref?.repo ?? "", ref?.owner)
    .then((read) => readFacts(read, reviewer.task, review))
    .then(
      (facts) => ({ facts }),
      (error: unknown) => ({ error }),
    );
}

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
