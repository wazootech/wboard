import { PAYER_LABEL } from "@/backend/payer.ts";
import { MAX_ROUNDS } from "@/backend/review-policy/policy.ts";
import type { ReviewSettings } from "@/backend/review-policy/reviewer.ts";
import type { RunRecord } from "@/core/run.ts";

/** MIN_REVIEW_CENTS is the least budget a review starts with. A delegation with less left gets none, and a person reviews. */
export const MIN_REVIEW_CENTS = 50;

/** refusal says why a review may not start for a writer's pull request, or undefined when it may. */
export function refusal(
  settings: ReviewSettings,
  writer: RunRecord,
  round: number,
  model?: string,
  pull?: number,
  left?: number,
): string | undefined {
  const last = Math.min(settings.policy.maxRounds, MAX_ROUNDS);
  if (round > last) return `round ${round} is past the last round, ${last}, so a person reviews`;
  if (writer.payer !== settings.payer) return `reviews cannot bill ${PAYER_LABEL[writer.payer]} yet`;
  if (!model) return `no reviewer model pairs with ${writer.model}`;
  if (pull === undefined) return "the pull request is not in the work item's repository";
  // Without the writer's cost, what is left of the budget is unknown, so nothing is paid for.
  if (writer.usage?.cents === undefined) return "writer cost unknown";
  if ((left ?? 0) < MIN_REVIEW_CENTS) return "too little budget is left to review";
  return undefined;
}
