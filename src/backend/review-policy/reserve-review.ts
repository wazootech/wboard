import type { RunRecord } from "@/core/run.ts";
import type { Internal } from "@/worker/internal.ts";

type Wanted = Parameters<Internal["reserve"]>[0];

/**
 * reserveReview reserves a review. When a review of another repository that had this name holds the usual key, it takes
 * one of its own, the same for every sync of this writer (#250).
 */
export async function reserveReview(internal: Internal, wanted: Wanted, writer: RunRecord, known: RunRecord[]) {
  const reservation = await internal.reserve(wanted);
  if (reservation.kind !== "existing") return reservation;
  const holder = reservation.session;
  // This writer's own, one a racing sync just made, or one that surely reviewed this repository: it stands.
  const ours = holder.review?.writer === writer.id || known.some((run) => run.id === holder.id && !run.guessed);
  return ours ? reservation : internal.reserve({ ...wanted, intentKey: `${wanted.intentKey}|${writer.id}` });
}

/** reserveFix reserves a fix, under its own key when another repository's fixer of this name holds the usual one. */
export async function reserveFix(internal: Internal, wanted: Wanted, reviewer: RunRecord) {
  const reservation = await internal.reserve(wanted);
  if (reservation.kind !== "existing" || reservation.session.fixes?.reviewer === reviewer.id) return reservation;
  return internal.reserve({ ...wanted, intentKey: `${wanted.intentKey}|${reviewer.id}` });
}
