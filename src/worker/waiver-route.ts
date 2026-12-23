import type { SettlementWaiver } from "@/core/seal/waiver.ts";
import type { EventLog } from "@/worker/event-log.ts";
import type { SpendSql } from "@/worker/spend.ts";
import { WaiverEvents } from "@/worker/waiver-events.ts";
import { WaiverStore } from "@/worker/waiver-store.ts";
import { INSIDE, ourWords } from "@/backend/our-words.ts";

/** WAIVERS_PATH is where the Worker reads an org's verified waivers. It is never routed from outside. */
export const WAIVERS_PATH = "/internal/waivers/";

/** openWaivers makes an org's waiver store, verifying under the key derived from its SESSION_SECRET. */
export function openWaivers(sql: SpendSql, log: EventLog, secret = ""): WaiverStore {
  return new WaiverStore(sql, new WaiverEvents(log), secret);
}

const json = (status: number, body: unknown) => Response.json(body, { status });

/**
 * handleWaivers answers `/internal/waivers/`: `GET ?run=<id>` lists the run's waivers that count (`&withdrawn`
 * adds the withdrawn ones), and `POST` records a signed waiver. The web action signs through `waiver-sign.ts` instead. A refusal is a 409.
 */
export async function handleWaivers(request: Request, store: WaiverStore): Promise<Response> {
  try {
    if (request.method === "GET") {
      const params = new URL(request.url).searchParams;
      const run = params.get("run");
      if (!run) return json(400, { error: "name a run" });
      return json(200, params.has("withdrawn") ? store.signedForRun(run) : store.verifiedForRun(run));
    }
    if (request.method === "POST") return json(200, store.record((await request.json()) as SettlementWaiver));
    return json(405, { error: "method not allowed" });
  } catch (error) {
    return json(409, { error: ourWords(error, INSIDE) });
  }
}
