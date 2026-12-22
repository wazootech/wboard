import type { CardReview } from "@/backend/review-policy/card.ts";
import type { Inputs, Projected } from "@/core/log/inputs.ts";
import type { RunRecord } from "@/core/run.ts";
import { type CardRecord, verdictPull } from "@/core/verdict/card-record.ts";
import { cursorOf } from "@/worker/cursor.ts";
import type { EventLog } from "@/worker/event-log.ts";
import { recordedAfterMerge } from "@/worker/override-checks.ts";
import type { Placed } from "@/worker/placed.ts";

/** RecordFor reads the latest verdict record of a task's pull request (`owner/repo#n`), as the card shows it. */
export type RecordFor = (task: string, pullRequest: string, runExists: boolean) => CardRecord | undefined;

type RunOf = (runId: string) => RunRecord | undefined;

/** withRecord joins a review with its pull request's latest verdict record (#323). */
function withRecord(task: string, review: CardReview, runOf: RunOf, recordFor: RecordFor): CardReview {
  // Only the record of the run the card was built from shows: another round's result is not this card's.
  const id = review.runId;
  const run = id === undefined ? undefined : runOf(id);
  const pull = verdictPull(task, review.pullRequest);
  const record = pull === undefined || id === undefined ? undefined : recordFor(task, pull, run !== undefined);
  const { stale } = review;
  // A fixer has no reviewer run and no record: both are undefined, which is no match.
  return record && record.reviewerRunId === id ? { ...review, record: { ...record, ...(stale && { stale }) } } : review;
}

/** shownReviews adds each review's record, and drops whom to offer an override off the board once it is recorded. */
export function shownReviews(
  { data, at, parts }: Placed<CardReview>,
  runOf: RunOf,
  log?: EventLog,
  recordFor?: RecordFor,
): Placed<CardReview> {
  const recorded = log && recordedAfterMerge(log);
  // A part often says what its whole name does, so each run's record is read once.
  const joins = new Map<string, CardReview>();
  const shown = (task: string, review: CardReview): CardReview => {
    const said = JSON.stringify([task, review]);
    if (!joins.has(said)) joins.set(said, recordFor ? withRecord(task, review, runOf, recordFor) : review);
    const joined = joins.get(said)!;
    if (!joined.override || !recorded?.has(joined.override)) return joined;
    const { overrideFor: _done, ...rest } = joined;
    return rest;
  };
  return {
    data: Object.fromEntries(Object.entries(data).map(([task, review]) => [task, shown(task, review)])),
    at,
    parts: parts.map((part) => ({ ...part, value: shown(part.task, part.value) })),
  };
}

/** projected is the body of a card read: each name's records, their parts, and what they were read from. */
export function projected<T>(placed: Placed<T>, log?: EventLog): Projected<Record<string, T>> & Placed<T> {
  const inputs: Inputs = { registry: { evaluatedAt: Date.now(), tasks: Object.keys(placed.data).length } };
  return { cursor: cursorOf(log), inputs, ...placed };
}
