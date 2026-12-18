import { eventHash } from "@/core/log/hash.ts";
import type { LogEvent, ReadEvent } from "@/core/log/types.ts";

/** Verification is the result of checking a range: ok, or the first sequence where the chain breaks. */
export type Verification = { ok: true; count: number } | { ok: false; brokenSeq: number; why: BreakReason };

/** BreakReason says what was wrong at the first broken sequence. */
export type BreakReason = "event_hash" | "prev_hash" | "sequence" | "malformed" | "range";

/**
 * verifyRange recomputes each event's hash and checks each link, starting from the previous hash the range is anchored
 * to (the genesis hash for seq 1, or the `event_hash` of the event before the range). It reports the first sequence
 * where the chain breaks, which catches a deleted, inserted, edited, or reordered event. For a gap or a reorder that is
 * the sequence that was expected. An event that cannot be hashed is a break, never a throw: the input is untrusted.
 */
export function verifyRange(events: ReadonlyArray<LogEvent | ReadEvent>, anchorPrevHash: string): Verification {
  let prev = anchorPrevHash;
  let expectedSeq: number | null = null;
  for (const event of events) {
    if (event === null || typeof event !== "object" || !Number.isSafeInteger(event.seq) || event.seq < 1)
      return { ok: false, brokenSeq: expectedSeq ?? 0, why: "malformed" };
    expectedSeq ??= event.seq;
    if (event.seq !== expectedSeq) return { ok: false, brokenSeq: expectedSeq, why: "sequence" };
    if (event.prev_hash !== prev) return { ok: false, brokenSeq: event.seq, why: "prev_hash" };
    let hash: string;
    try {
      hash = eventHash(event);
    } catch {
      return { ok: false, brokenSeq: event.seq, why: "malformed" };
    }
    if (hash !== event.event_hash) return { ok: false, brokenSeq: event.seq, why: "event_hash" };
    prev = event.event_hash;
    expectedSeq = event.seq + 1;
  }
  return { ok: true, count: events.length };
}
