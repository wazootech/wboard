import type { CardReview } from "@/backend/review-policy/card.ts";
import type { Failure } from "@/core/board.ts";
import type { Inputs, Projected } from "@/core/log/inputs.ts";
import type { Part, Placed } from "@/worker/placed.ts";
import type { CardEvidence } from "@/core/seal/view.ts";
import type { TaskSpend } from "@/core/spend.ts";
import { ORG_HEADER, type PresenceStub } from "@/worker/route.ts";
import { RUNS_PATH } from "@/worker/runs-route.ts";
import { SPEND_PATH } from "@/worker/spend.ts";

const SESSIONS = `https://presence.internal${SPEND_PATH}sessions`;

/** CardRead is a per-task read as a map, with the log position and inputs the PresenceObject reported. */
export type CardRead<T> = Projected<Map<string, T>> & {
  /** at and parts let records follow a renamed repository's card (#250). */
  at?: Record<string, number>;
  parts?: Part<T>[];
  /** failed names the read when it failed; absent on success. */
  failed?: string;
};

function isProjected(body: unknown): body is Projected<Record<string, unknown>> {
  const b = body as Record<string, unknown> | null;
  return (
    typeof b === "object" &&
    b !== null &&
    typeof b.cursor === "number" &&
    Number.isFinite(b.cursor) &&
    typeof b.inputs === "object" &&
    b.inputs !== null &&
    typeof b.data === "object" &&
    b.data !== null
  );
}

async function read<T>(org: string, presence: PresenceStub, url: string, what: string): Promise<CardRead<T>> {
  const request = new Request(url);
  request.headers.set(ORG_HEADER, org);
  try {
    const response = await presence.fetch(request);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body: unknown = await response.json();
    if (!isProjected(body)) throw new Error("unexpected response shape");
    const { cursor, inputs, at, parts } = body as typeof body & Partial<Placed<T>>;
    return { cursor, inputs, at, parts, data: new Map(Object.entries(body.data) as [string, T][]) };
  } catch (error) {
    console.warn(`wboard ${what}:`, error instanceof Error ? error.message : String(error));
    return { cursor: 0, inputs: {}, data: new Map(), failed: what };
  }
}

/**
 * provenance is the log position and inputs a board reflects: the reads' own inputs, the presence snapshot
 * (captured once beside the read), and the GitHub tasks read at `readAt`. The cursor is the lowest of the reads that
 * succeeded, since the board reflects no more than that; failed reads are named in `inputs.failed`.
 */
export function provenance(
  reads: ReadonlyArray<CardRead<unknown>>,
  presence: { records: number; evaluatedAt: number },
  readAt: number,
): { cursor: number; inputs: Inputs } {
  const ok = reads.filter((r) => !r.failed);
  const inputs: Inputs = Object.assign({}, ...ok.map((r) => r.inputs));
  inputs.presence = presence;
  inputs.board = { facts: ["tasks"], readAt };
  const failed = reads.flatMap((r) => (r.failed ? [r.failed] : []));
  if (failed.length > 0) inputs.failed = failed;
  return { cursor: ok.length > 0 ? Math.min(...ok.map((r) => r.cursor)) : 0, inputs };
}

/**
 * readTaskSpend reads the recent spend per task from the org's PresenceObject. Spend is extra on the board, so a
 * failure shows no spend rather than no board.
 */
export function readTaskSpend(org: string, presence: PresenceStub): Promise<CardRead<TaskSpend>> {
  return read(org, presence, SESSIONS, "spend");
}

/** readTaskEvidence reads each task's latest writer's evidence from the org's PresenceObject (#313). A failure shows none. */
export function readTaskEvidence(org: string, presence: PresenceStub): Promise<CardRead<CardEvidence>> {
  return read(org, presence, `https://presence.internal${RUNS_PATH}?evidence`, "evidence");
}

/** readTaskFailures reads why each task's latest writer run failed (#536). A failed read shows no line. */
export function readTaskFailures(org: string, presence: PresenceStub): Promise<CardRead<Failure>> {
  return read(org, presence, `https://presence.internal${RUNS_PATH}?failures`, "failures");
}

/**
 * readTaskReviews reads each task's latest review or fix from the org's PresenceObject (#158). Like spend, a failure
 * shows no reviews rather than no board.
 */
export function readTaskReviews(org: string, presence: PresenceStub): Promise<CardRead<CardReview>> {
  return read(org, presence, `https://presence.internal${RUNS_PATH}?reviews`, "reviews");
}
