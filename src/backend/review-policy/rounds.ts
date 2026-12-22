import { samePull } from "@/backend/review-policy/pull.ts";
import type { RunRecord } from "@/core/run.ts";
import { isFinal } from "@/core/lifecycle.ts";

/**
 * roundAfter is the review round a writer's done report on a pull request starts: one past the highest round of any
 * ended reviewer on that pull request, failed ones too, whichever writer it ran for, so a later writer or a person's
 * push gets a new round. It is undefined when a reviewer started after the writer ended, which read the writer's head.
 * `sessions` are the task's.
 */
export function roundAfter(writer: RunRecord, pullRequest: string, sessions: readonly RunRecord[]): number | undefined {
  const reviews = sessions.filter((s) => !s.guessed && samePull(writer.task, pullRequest, s));
  if (reviews.some((s) => startedAfter(writer, s))) return undefined;
  return lastRound(reviews) + 1;
}

const startedAfter = (writer: RunRecord, run: RunRecord) => run.startedAt >= (writer.endedAt ?? writer.startedAt);

const lastRound = (reviews: readonly RunRecord[]) =>
  Math.max(0, ...reviews.filter((s) => isFinal(s.state) && !s.review?.unused).map((s) => s.review?.round ?? 0));

/**
 * doubtAfter says why a person should review instead, when runs that are only guessed to be this pull request's would
 * have stopped the review or used up its rounds (#250).
 */
export function doubtAfter(writer: RunRecord, pullRequest: string, sessions: readonly RunRecord[], maxRounds: number) {
  const guessed = sessions.filter((s) => s.guessed && samePull(writer.task, pullRequest, s));
  const may = "that may be of this pull request, under another name of the repository";
  if (guessed.some((s) => startedAfter(writer, s))) return `a review ${may}, started after the work ended`;
  return lastRound(guessed) >= maxRounds ? `earlier reviews ${may}, used every round` : undefined;
}
