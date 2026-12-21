import type { PresenceHub } from "@/worker/hub.ts";

/** LEASES_PATH is where the Worker renews and releases leases its cloud sessions hold. It is never routed from outside. */
export const LEASES_PATH = "/internal/leases/";

/** LeaseRequest names a task and the session that should hold it. */
export interface LeaseRequest {
  task: string;
  session: string;
}

/**
 * handleLeases answers `POST /internal/leases/renew` and `POST /internal/leases/release` with `{ "held": boolean }`:
 * whether the named session held the task. A session that does not hold it changes nothing.
 */
export async function handleLeases(request: Request, hub: PresenceHub): Promise<Response> {
  const action = new URL(request.url).pathname.slice(LEASES_PATH.length);
  if (request.method !== "POST" || (action !== "renew" && action !== "release")) {
    return Response.json({ error: "not found" }, { status: 404 });
  }
  const body = (await request.json().catch(() => null)) as Partial<LeaseRequest> | null;
  if (typeof body?.task !== "string" || typeof body.session !== "string") {
    return Response.json({ error: "send work item and session" }, { status: 400 });
  }
  const held = action === "renew" ? hub.renewHeld(body.task, body.session) : hub.releaseHeld(body.task, body.session);
  return Response.json({ held });
}
