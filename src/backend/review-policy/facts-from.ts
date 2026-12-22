import { ChecksUnreadable, type CheckState } from "@/core/scm/check-state.ts";
import type { ReviewFacts } from "@/backend/review-policy/facts.ts";
import type { ReviewRecord } from "@/backend/review-policy/record.ts";
import type { Fact } from "@/core/scm/fact.ts";
import type { ChangeView, CheckResult } from "@/core/scm/view.ts";

/** PatchFacts is what a change's patch gives the gate: every path it touches, and the first mode problem, if any. */
export interface PatchFacts {
  paths: string[];
  modeProblem?: string;
  versionBump: boolean;
}

const CI: Record<CheckResult, CheckState> = { passed: "green", pending: "pending", failed: "red" };

/** unreadable is the error an unknown fact throws: ChecksUnreadable for a cut-short list, else the original reason. */
const unreadable = (reason: string): Error => {
  const error = reason === new ChecksUnreadable().message ? new ChecksUnreadable() : new Error(reason);
  unknownChecks.add(error);
  return error;
};

const unknownChecks = new WeakSet<object>();

/** isUnknownChecks is true for an error thrown because a fact about checks was unknown. */
export const isUnknownChecks = (error: unknown): boolean => error instanceof Error && unknownChecks.has(error);

/** ciOf reads a checks fact as a CI state. Unknown checks throw, never green. */
export function ciOf(checks: Fact<CheckResult>): CheckState {
  if (checks.state === "unknown") throw unreadable(checks.reason);
  return checks.state === "absent" ? "unavailable" : CI[checks.value];
}

/**
 * factsFrom maps a change's view, patch, checks and required-check count to the facts the gate decides on. It fails
 * closed, as the reads always have: unknown checks, or unknown required checks once the checks passed, throw. The
 * required count matters only when the checks passed, so it is read only then.
 */
export function factsFrom(
  view: ChangeView,
  review: ReviewRecord,
  patch: PatchFacts,
  checks: Fact<CheckResult>,
  required: Fact<number>,
): Omit<ReviewFacts, "files" | "baseRef" | "baseSha" | "evaluation"> {
  const ci = ciOf(checks);
  const { mergeable } = view.evaluation;
  const facts: Omit<ReviewFacts, "files" | "baseRef" | "baseSha" | "evaluation"> = {
    mergeable: mergeable.state === "present" && mergeable.value,
    mergeKnown: mergeable.state !== "unknown",
    paths: patch.paths,
    versionBump: patch.versionBump,
    deploys: true,
    ...(patch.modeProblem === undefined ? {} : { modeProblem: patch.modeProblem }),
    round: review.round,
    ciGreen: ci === "green",
    ci,
    head: view.pin.head.id,
    truncated: review.truncated !== false,
  };
  if (ci !== "green") return facts;
  if (required.state === "unknown") throw unreadable(required.reason);
  return required.state === "present" ? { ...facts, requiredChecks: required.value } : facts;
}
