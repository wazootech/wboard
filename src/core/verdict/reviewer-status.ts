import type { CheckState } from "@/core/scm/check-state.ts";
import type { ReviewReport } from "@/backend/review-policy/verdict.ts";
import type { Capped } from "@/core/verdict/requirement.ts";
import type { CheckStatus, NamedCheck } from "@/core/verdict/types.ts";

/** CHECKS_NAME is the one aggregate CI check; per-check names are a later change. */
export const CHECKS_NAME = "required_checks";

/** NOTES_UNKNOWN names the check that marks a pass whose reviewer reported no findings data. */
export const NOTES_UNKNOWN = "notes_unknown";

/**
 * FOR_WAIT names the check that marks a record saved only so a waiting decision can name it (#140). The gate never
 * judges such a record, and as a check that does not hold it could never merge one.
 */
export const FOR_WAIT = "made_for_wait";

/** forWait is true for a record saved for a wait, which is made again before anything is decided from it. */
export const forWait = ({ checks }: { checks: readonly NamedCheck[] }): boolean =>
  checks.some((c) => c.name === FOR_WAIT);

/** checksOf maps CI and the reviewer's coverage to checks: green holds, red is broken, anything else is not checked. */
export function checksOf(ci: CheckState, report: ReviewReport, issueCut: boolean): NamedCheck[] {
  const state: CheckStatus = ci === "green" ? "holds" : ci === "red" ? "broken" : "not_checked";
  const checks: NamedCheck[] = [{ name: CHECKS_NAME, status: state }];
  if (report.verdict === "merge" && !report.findings) checks.push({ name: NOTES_UNKNOWN, status: "not_checked" });
  if (issueCut) checks.push({ name: "scope_not_checked", status: "not_checked" });
  return checks;
}

/** statusOf maps what a reviewer reported to a verdict status; a red CI never lets a plain pass stand. */
export function statusOf(report: ReviewReport, ci: CheckState): Capped {
  if (report.verdict === "iterate") return { status: "fail" };
  if (report.verdict === "human") return { status: "inconclusive", inconclusiveReason: "needs_person" };
  const found = report.findings;
  if (found && found.blocking > 0) return { status: "inconclusive", inconclusiveReason: "needs_person" };
  const clean = found !== undefined && found.minor === 0 && found.nit === 0;
  return { status: clean && ci !== "red" ? "pass" : "pass_with_notes" };
}
