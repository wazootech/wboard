import type { TaskSpend } from "@/core/spend.ts";
import { ORG_HEADER, type PresenceStub } from "@/worker/route.ts";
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
    return new Map(Object.entries((await response.json()) as Record<string, TaskSpend>));
  } catch (error) {
    console.warn("wboard spend:", error instanceof Error ? error.message : String(error));
    return new Map();
  }
}
