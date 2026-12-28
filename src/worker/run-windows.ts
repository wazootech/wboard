import type { RunRecord } from "@/core/run.ts";
/** REVIEW_SWEEP_MS is how far back the sweep for missed reviews looks: writers that started within it. */
export const REVIEW_SWEEP_MS = 24 * 60 * 60_000;

/** REVIEW_CARD_MS is how far back the board looks for a task's latest review or fix. */
export const REVIEW_CARD_MS = 7 * 24 * 60 * 60_000;

/** REVIEWER_HARD_MS is when sync fails a reviewer it still cannot stop, so a stuck stop cannot hold the task forever. */
export const REVIEWER_HARD_MS = 60 * 60_000;

/** REVIEW_SWEEP_MAX caps the writers one sweep returns, so a backlog costs a few reviews a run, never a burst. */
export const REVIEW_SWEEP_MAX = 10;

/** LIVE selects the runs that have not ended. */
export const LIVE = "state NOT IN ('completed', 'failed', 'stopped', 'lost')";

/** holdsLease picks the runs a lapsed or released lease ends: writers only, and only `run` when one is named. */
export const holdsLease = (run?: string) => (record: RunRecord) =>
  !record.review && !record.fixes && (!run || record.id === run);
