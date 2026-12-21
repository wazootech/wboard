import type { SettlementWaiver } from "@/core/seal/waiver.ts";
import type { EventLog } from "@/worker/event-log.ts";
import type { SpendSql } from "@/worker/spend.ts";
import { WaiverEvents } from "@/worker/waiver-events.ts";
import { WaiverStore } from "@/worker/waiver-store.ts";

/** WAIVERS_PATH is where the Worker reads an org's verified waivers. It is never routed from outside. */
export const WAIVERS_PATH = "/internal/waivers/";

/** openWaivers makes an org's waiver store, verifying under the key derived from its SESSION_SECRET. */
export function openWaivers(sql: SpendSql, log: EventLog, secret = ""): WaiverStore {
  return new WaiverStore(sql, new WaiverEvents(log), secret);
}

const json = (status: number, body: unknown) => Response.json(body, { status });

/**
 * handleWaivers answers `/internal/waivers/`: `GET ?run=<id>` lists the run's waivers whose signature verifies, and
 * `POST` records a signed waiver. Nothing but tests posts one until the web action of slice H. A refusal is a 409.
 */
export async function handleWaivers(request: Request, store: WaiverStore): Promise<Response> {
  try {
    if (request.method === "GET") {
      const run = new URL(request.url).searchParams.get("run");
      return run ? json(200, store.verifiedForRun(run)) : json(400, { error: "name a run" });
    }
    if (request.method === "POST") return json(200, store.record((await request.json()) as SettlementWaiver));
    return json(405, { error: "method not allowed" });
  } catch (error) {
    return json(409, { error: error instanceof Error ? error.message : String(error) });
  }
}
