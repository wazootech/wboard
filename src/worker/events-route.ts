import type { EventLog } from "@/worker/event-log.ts";
import { FACTORY_REFUSAL_PATH, handleFactoryRefusal } from "@/worker/factory-refusal.ts";

/** EVENTS_PATH is where the Worker reads an org's event log in its PresenceObject. It is never routed from outside. */
export const EVENTS_PATH = "/internal/events/";

/** handleEvents answers GET `/internal/events/stats` with the count, the last 24 hours' count, and the database size. */
export function handleEvents(request: Request, log: EventLog): Response {
  if (new URL(request.url).pathname.slice(EVENTS_PATH.length) !== "stats")
    return Response.json({ error: "not found" }, { status: 404 });
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405 });
  return Response.json(log.stats());
}

/** routeEvents answers everything under `/internal/events/`: the stats, and a refused factory Start to record. */
export async function routeEvents(request: Request, log: EventLog): Promise<Response> {
  if (new URL(request.url).pathname === FACTORY_REFUSAL_PATH) return handleFactoryRefusal(request, log);
  return handleEvents(request, log);
}
