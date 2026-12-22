/** REVIEW_SWEEP_MS is how far back the sweep for missed reviews looks: writers that started within it. */
export const REVIEW_SWEEP_MS = 24 * 60 * 60_000;

/** REVIEW_CARD_MS is how far back the board looks for a task's latest review or fix. */
export const REVIEW_CARD_MS = 7 * 24 * 60 * 60_000;

/** REVIEW_SWEEP_MAX caps the writers one sweep returns, so a backlog costs a few reviews a run, never a burst. */
export const REVIEW_SWEEP_MAX = 10;

/** LIVE selects the runs that have not ended. */
export const LIVE = "state NOT IN ('completed', 'failed', 'stopped', 'lost')";
