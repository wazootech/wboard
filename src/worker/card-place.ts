import { type CardReview, reviewsByTask } from "@/backend/review-policy/card.ts";
import type { RunRecord } from "@/core/run.ts";
import type { CardEvidence } from "@/core/seal/view.ts";
import type { Moved, Placed } from "@/worker/placed.ts";
import type { Cards } from "@/worker/card-key.ts";

const byTask = (runs: readonly RunRecord[]) => Map.groupBy(runs, (run) => run.task);

/**
 * place puts what runs say on the cards of their repositories' names, and lists in `moved` whatever each name's own
 * runs say that its card no longer shows, so nothing is hidden (#250). `read` gives what the runs of one name say.
 * An `open` objection of runs with a registry row stays on its card over anything newer from runs without one.
 */
export function place<T>(
  runs: readonly RunRecord[],
  cards: Cards,
  read: (runs: RunRecord[]) => T | undefined,
  open: (value: T) => boolean = () => false,
): Placed<T> {
  const onCards = runs.flatMap((run) => {
    const task = cards.key(run.id, run.task);
    return task === undefined ? [] : [{ ...run, task }];
  });
  const data: Record<string, T> = {};
  for (const [task, there] of byTask(onCards)) {
    const proven = there.filter((run) => cards.proven(run.id));
    const objection = proven.length > 0 ? read(proven) : undefined;
    const value = objection !== undefined && open(objection) ? objection : read(there);
    if (value !== undefined) data[task] = value;
  }
  const shown = new Map(Object.entries(data).map(([task, value]) => [JSON.stringify(value), task]));
  const moved: Moved<T>[] = [];
  for (const [task, own] of byTask(runs)) {
    const value = read(own);
    if (value === undefined) continue;
    const said = JSON.stringify(value);
    if (JSON.stringify(data[task]) === said) continue;
    const on = shown.get(said);
    moved.push({ task, ...(on !== undefined && { on }), value });
  }
  return { data, moved };
}

/** reviewsOnCards places each name's latest review or fix. */
export const reviewsOnCards = (runs: readonly RunRecord[], cards: Cards): Placed<CardReview> =>
  place(
    runs,
    cards,
    (there) => Object.values(reviewsByTask(there))[0],
    (review) => review.status === "needs-you" || review.override !== undefined,
  );

/** evidenceOnCards places the evidence of each name's latest writer (#313). */
export function evidenceOnCards(
  writers: readonly RunRecord[],
  cards: Cards,
  evidenceFor: (run: RunRecord) => CardEvidence | undefined,
): Placed<CardEvidence> {
  const stored = new Map(writers.map((run) => [run.id, run]));
  const found = new Map<string, CardEvidence | undefined>();
  return place(writers, cards, (there) => {
    const { id } = there.reduce((latest, run) => (run.startedAt > latest.startedAt ? run : latest));
    if (!found.has(id)) found.set(id, evidenceFor(stored.get(id)!));
    return found.get(id);
  });
}
