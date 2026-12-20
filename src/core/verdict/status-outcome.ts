import type { Verdict } from "@/backend/review-policy/verdict.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import { NOTES_UNKNOWN } from "@/core/verdict/reviewer-status.ts";

/** StatusOutcome is what a verdict's status asks of gate(), and whether a merge carries notes. */
export interface StatusOutcome {
  verdict: Verdict;
  withNotes: boolean;
}

const count = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0;

/**
 * statusOutcome maps a verdict's status to the legacy verdict gate() reads. Notes at nit merge; notes above nit, or
 * with unknown totals, iterate; an inconclusive verdict goes to a person.
 */
export function statusOutcome(record: VerdictRecord): StatusOutcome {
  const { status, findingTotals: t } = record;
  if (status === "pass") return { verdict: "merge", withNotes: false };
  if (status === "fail") return { verdict: "iterate", withNotes: false };
  if (status === "pass_with_notes") {
    // The adapter writes zero totals when the reviewer reported none, and marks the gap with this check.
    if (record.checks?.some((c) => c.name === NOTES_UNKNOWN)) return { verdict: "iterate", withNotes: false };
    const nitsOnly = t && count(t.blocking) && count(t.minor) && t.blocking === 0 && t.minor === 0;
    return nitsOnly ? { verdict: "merge", withNotes: true } : { verdict: "iterate", withNotes: false };
  }
  return { verdict: "human", withNotes: false };
}
