import type { CardReview } from "@/backend/review-policy/card.ts";
import type { Projected } from "@/core/log/project.ts";
import type { TaskSpend } from "@/core/spend.ts";
import { ORG_HEADER, type PresenceStub } from "@/worker/route.ts";
import { SESSIONS_PATH } from "@/worker/sessions-route.ts";
import { SPEND_PATH } from "@/worker/spend.ts";

const SESSIONS = `https://presence.internal${SPEND_PATH}sessions`;

/**
 * readTaskSpend reads the recent spend per task from the org's PresenceObject. Spend is extra on the board, so a
 * failure shows no spend rather than no board.
 */
export async function readTaskSpend(org: string, presence: PresenceStub): Promise<Map<string, TaskSpend>> {
  const request = new Request(SESSIONS);
  request.headers.set(ORG_HEADER, org);
  try {
    const response = await presence.fetch(request);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return new Map(Object.entries(((await response.json()) as Projected<Record<string, TaskSpend>>).data));
  } catch (error) {
    console.warn("wboard spend:", error instanceof Error ? error.message : String(error));
    return new Map();
  }
}

/**
 * readTaskReviews reads each task's latest review or fix from the org's PresenceObject (#158). Like spend, a failure
 * shows no reviews rather than no board.
 */
export async function readTaskReviews(org: string, presence: PresenceStub): Promise<Map<string, CardReview>> {
  const request = new Request(`https://presence.internal${SESSIONS_PATH}?reviews`);
  request.headers.set(ORG_HEADER, org);
  try {
    const response = await presence.fetch(request);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return new Map(Object.entries(((await response.json()) as Projected<Record<string, CardReview>>).data));
  } catch (error) {
    console.warn("wboard reviews:", error instanceof Error ? error.message : String(error));
    return new Map();
  }
}
