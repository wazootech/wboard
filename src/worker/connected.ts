import type { VaultStorage } from "@/worker/vault.ts";

/** CONNECTED_PATH is where the Worker keeps when each person's first session checked in, in an org's PresenceObject. */
export const CONNECTED_PATH = "/internal/connected/";

// A GitHub login, lower-cased. Enterprise Managed User logins have an underscore (`mona_acme`).
const LOGIN = /^[a-z0-9][a-z0-9_-]{0,38}$/;

// The record is keyed by login, not account ID, because it is only a hint for the Connect panel: a renamed member sees
// "not connected" until their next check-in, and a reused login sees a mark that the next check-in would set anyway.
/** markConnected records the first time `login` checked in. Later check-ins change nothing. */
export function markConnected(storage: VaultStorage, login: string, now: number): void {
  const name = login.toLowerCase();
  if (!LOGIN.test(name)) return;
  const key = `connected:${name}`;
  if (storage.get<number>(key) === undefined) storage.put(key, now);
}

/** handleConnected answers GET `/internal/connected/<login>` with `{ at }`, or 404 for a person who has not checked in. */
export function handleConnected(request: Request, storage: VaultStorage): Response {
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405 });
  const login = new URL(request.url).pathname.slice(CONNECTED_PATH.length).toLowerCase();
  if (!LOGIN.test(login)) return Response.json({ error: "bad login" }, { status: 400 });
  const at = storage.get<number>(`connected:${login}`);
  return at === undefined ? new Response(null, { status: 404 }) : Response.json({ at });
}
