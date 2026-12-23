import { hostPlace } from "@/backend/host-adapter.ts";
import type { Column, Stop } from "@/core/board.ts";
import type { Fetch } from "@/core/fetch.ts";
import type { RunRecord } from "@/core/run.ts";
import { startedRun } from "@/core/scm/person.ts";
import { isOrgOwner } from "@/hosted/org-role.ts";
import { internalFor } from "@/worker/internal.ts";
import type { PresenceStub } from "@/worker/route.ts";

/** StopViewer is the signed-in person a board's Stop buttons are worked out for. */
export interface StopViewer {
  org: string;
  presence: PresenceStub;
  session: { userId?: number; accessToken: string };
  fetch: Fetch;
}

/**
 * readStoppable lists, by lowercased work item, what the viewer may stop: the live runs they started, or any for an org
 * owner. The retract route checks the same again. A failed read shows no button rather than no board.
 */
export async function readStoppable(deps: StopViewer): Promise<Map<string, Stop>> {
  const stops = new Map<string, Stop>();
  const { userId, accessToken } = deps.session;
  if (userId === undefined) return stops;
  try {
    const internal = internalFor(deps.org, deps.presence);
    const live = (await internal.live()).filter((r) => r.delegation);
    const others = live.some((r) => !startedRun(r, userId));
    const owner = others && (await isOrgOwner(deps.org, accessToken, deps.fetch).catch(() => false));
    const mine = live.filter((r) => owner || startedRun(r, userId));
    for (const runs of Map.groupBy(mine, (r) => r.delegation!).values()) {
      const task = runs[0]!.task.toLowerCase();
      const stopping = (await internal.retractedAt?.(runs[0]!.delegation!)) !== undefined;
      // One per card: a delegation not yet asked to stop comes before one that is still stopping.
      if (!stops.has(task) || !stopping) stops.set(task, stopOf(runs, stopping));
    }
  } catch (error) {
    console.warn("wboard stop:", error instanceof Error ? error.message : String(error));
  }
  return stops;
}

function stopOf(runs: RunRecord[], stopping: boolean): Stop {
  const host = runs.map((r) => hostPlace(r.meta)?.machine).find(Boolean);
  return { delegation: runs[0]!.delegation!, runs: runs.length, ...(host && { host }), ...(stopping && { stopping }) };
}

/** withStops puts each work item's Stop on its card. */
export function withStops(columns: Column[], stops: ReadonlyMap<string, Stop>): Column[] {
  return columns.map(({ name, cards }) => ({
    name,
    cards: cards.map((card) => {
      const stop = stops.get(card.task.id.toLowerCase());
      return stop ? { ...card, stop } : card;
    }),
  }));
}
