import type { Miniflare } from "miniflare";

const BASE = "https://presence.internal/internal";

/**
 * driveEvents checks the event log in a real SQLite Durable Object: its tables and triggers are created, and a store
 * write appends in its own transaction (nested transactionSync, which bun:sqlite tests cannot prove, #244).
 */
export async function driveEvents(mf: Miniflare): Promise<void> {
  const namespace = await mf.getDurableObjectNamespace("PRESENCE");
  const stub = namespace.get(namespace.idFromName("acme"));
  const count = async () => ((await (await stub.fetch(`${BASE}/events/stats`)).json()) as { count: number }).count;
  const send = async (method: string, path: string, body: unknown, status: number) => {
    const response = await stub.fetch(`${BASE}/${path}`, { method, body: JSON.stringify(body) });
    if (response.status !== status) throw new Error(`${method} ${path} got HTTP ${response.status}, not ${status}`);
  };
  if ((await count()) !== 0) throw new Error("a new org's event log is not empty");
  // A valid shape, so run_claimed appends and budget_reserved is then refused for its payer.
  const refused = {
    id: "ws_refused",
    payer: "nobody",
    task: "acme/app#9",
    userId: 7,
    adapter: "fake",
    nativeId: "",
    state: "starting",
    budgetCents: 500,
    intentKey: "refused",
    startedAt: Date.now(),
    heartbeatAt: Date.now(),
  };
  const refusal = await stub.fetch(`${BASE}/sessions/reserve`, { method: "POST", body: JSON.stringify(refused) }).then(
    (response) => response.status,
    () => "threw",
  );
  if (typeof refusal === "number" && refusal < 500)
    throw new Error(`a refused append answered ${refusal}, not a throw or 5xx`);
  if ((await count()) !== 0) throw new Error("a refused append left events behind");
  const missing = await stub.fetch(`${BASE}/sessions/ws_refused`);
  if (missing.status !== 404) throw new Error("a refused append left its session behind");
  const session = {
    id: "ws_events",
    task: "acme/app#9",
    userId: 7,
    adapter: "fake",
    payer: "org",
    nativeId: "",
    state: "starting",
    budgetCents: 500,
    intentKey: "events",
    startedAt: Date.now(),
    heartbeatAt: Date.now(),
  };
  await send("POST", "sessions/reserve", session, 201);
  if ((await count()) !== 2) throw new Error("reserving a session did not log its claim and budget");
  await send("PATCH", "sessions/ws_events", { nativeId: "sesn_events" }, 200);
  await send("PATCH", "sessions/ws_events", { move: { state: "lost", endedBy: "lease-expiry" } }, 200);
  if ((await count()) !== 4) throw new Error("a session update did not log its start and end");
  const counts = { inputTokens: 1, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0, activeSeconds: 3 };
  const spend = { session: "sesn_events", task: "acme/app#9", userId: 7, login: "ada", payer: "org", model: "m" };
  const record = { ...spend, ...counts, harness: "h", cents: 9, startedAt: Date.now(), endedAt: Date.now() };
  await send("PUT", "spend/sessions", record, 204);
  if ((await count()) !== 6) throw new Error("a settled spend did not log its settlement");
}
