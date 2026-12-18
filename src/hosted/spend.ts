import type { CardReview } from "@/backend/review-policy/card.ts";
import type { Inputs, Projected } from "@/core/log/inputs.ts";
import type { TaskSpend } from "@/core/spend.ts";
import { ORG_HEADER, type PresenceStub } from "@/worker/route.ts";
import { SESSIONS_PATH } from "@/worker/sessions-route.ts";
import { SPEND_PATH } from "@/worker/spend.ts";

const SESSIONS = `https://presence.internal${SPEND_PATH}sessions`;

/** CardRead is a per-task read as a map, with the log position and inputs the PresenceObject reported. */
export type CardRead<T> = Projected<Map<string, T>>;

async function read<T>(org: string, presence: PresenceStub, url: string, what: string): Promise<CardRead<T>> {
  const request = new Request(url);
  request.headers.set(ORG_HEADER, org);
  try {
    const response = await presence.fetch(request);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = (await response.json()) as Projected<Record<string, T>>;
    return { cursor: body.cursor, inputs: body.inputs, data: new Map(Object.entries(body.data)) };
  } catch (error) {
    console.warn(`wboard ${what}:`, error instanceof Error ? error.message : String(error));
    return { cursor: 0, inputs: {}, data: new Map() };
  }
}

/**
 * provenance is the log position and inputs a board reflects: the reads' own inputs, the holders snapshot
 * (`holders` records, evaluated now), and the GitHub tasks read at `readAt`.
 */
export function provenance(
  reads: ReadonlyArray<CardRead<unknown>>,
  holders: number,
  readAt: number,
): { cursor: number; inputs: Inputs } {
  const inputs: Inputs = Object.assign({}, ...reads.map((r) => r.inputs));
  inputs.presence = { evaluatedAt: Date.now(), liveRuns: holders };
  inputs.board = { facts: ["tasks"], readAt };
  return { cursor: Math.max(0, ...reads.map((r) => r.cursor)), inputs };
}

/**
 * readTaskSpend reads the recent spend per task from the org's PresenceObject. Spend is extra on the board, so a
 * failure shows no spend rather than no board.
 */
export function readTaskSpend(org: string, presence: PresenceStub): Promise<CardRead<TaskSpend>> {
  return read(org, presence, SESSIONS, "spend");
}

/**
 * readTaskReviews reads each task's latest review or fix from the org's PresenceObject (#158). Like spend, a failure
 * shows no reviews rather than no board.
 */
export function readTaskReviews(org: string, presence: PresenceStub): Promise<CardRead<CardReview>> {
  return read(org, presence, `https://presence.internal${SESSIONS_PATH}?reviews`, "reviews");
}
