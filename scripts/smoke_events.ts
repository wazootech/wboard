import type { Miniflare } from "miniflare";
import { grantDelegation } from "./smoke_delegation.ts";

const BASE = "https://presence.internal/internal";

/**
 * driveEvents checks the event log in a real SQLite Durable Object: its tables and triggers are created, and a store
 * write appends in its own transaction (nested transactionSync, which bun:sqlite tests cannot prove, #244).
 */
export async function driveEvents(mf: Miniflare, secret: string): Promise<void> {
  const namespace = await mf.getDurableObjectNamespace("PRESENCE");
  const stub = namespace.get(namespace.idFromName("acme"));
  const count = async () => ((await (await stub.fetch(`${BASE}/events/stats`)).json()) as { count: number }).count;
  const send = async (method: string, path: string, body: unknown, status: number) => {
    const response = await stub.fetch(`${BASE}/${path}`, { method, body: JSON.stringify(body) });
    if (response.status !== status) throw new Error(`${method} ${path} got HTTP ${response.status}, not ${status}`);
  };
  if ((await count()) !== 0) throw new Error("a new org's event log is not empty");
  // Both runs sit under a granted delegation (#265), so the refusal below is the log's, not the orphan guard's. The
  // grant is one event, the baseline for the counts after it.
  await grantDelegation(stub, secret, "dlg_events", "acme/app#9");
  const base = await count();
  if (base !== 1) throw new Error("granting a delegation did not log one event");
  // A valid shape, so run_claimed appends and budget_reserved is then refused for its payer.
  const refused = {
    id: "ws_refused",
    payer: "nobody",
    delegation: "dlg_events",
    task: "acme/app#9",
    userId: 7,
    adapter: "fake",
    kind: "cloud",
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
  if ((await count()) !== base) throw new Error("a refused append left events behind");
  const missing = await stub.fetch(`${BASE}/sessions/ws_refused`);
  if (missing.status !== 404) throw new Error("a refused append left its session behind");
  const session = {
    id: "ws_events",
    task: "acme/app#9",
    userId: 7,
    adapter: "fake",
    kind: "cloud",
    payer: "org",
    delegation: "dlg_events",
    nativeId: "",
    state: "starting",
    budgetCents: 500,
    intentKey: "events",
    startedAt: Date.now(),
    heartbeatAt: Date.now(),
  };
  await send("POST", "sessions/reserve", session, 201);
  if ((await count()) !== base + 3)
    throw new Error("reserving a session did not log its claim, budget and attempt start");
  await send("PATCH", "sessions/ws_events", { nativeId: "sesn_events" }, 200);
  await send("PATCH", "sessions/ws_events", { move: { state: "lost", endedBy: "lease-expiry" } }, 200);
  if ((await count()) !== base + 6)
    throw new Error("a session update did not log its start, its end, and its attempt's end");
  const counts = { inputTokens: 1, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0, activeSeconds: 3 };
  const spend = { session: "sesn_events", task: "acme/app#9", userId: 7, login: "ada", payer: "org", model: "m" };
  const record = { ...spend, ...counts, harness: "h", cents: 9, startedAt: Date.now(), endedAt: Date.now() };
  await send("PUT", "spend/sessions", record, 204);
  if ((await count()) !== base + 8) throw new Error("a settled spend did not log its settlement");
  const message = {
    from: { kind: "person", id: "prof_00000000-0000-4000-8000-000000000007" },
    to: { kind: "task", id: "acme/app#9" },
    kind: "note",
    body: "hello",
    idempotencyKey: "smoke",
  };
  await send("POST", "messages/", message, 201);
  const sent = (await (await stub.fetch(`${BASE}/messages/?to=task:acme/app%239&all`)).json()) as { id: string }[];
  await send("PATCH", `messages/${sent[0]?.id}`, { state: "acknowledged" }, 200);
  if ((await count()) !== base + 10) throw new Error("a sent and acknowledged message did not log two events");
  await send("POST", "messages/", { ...message, idempotencyKey: "cut", body: "cut \ud800" }, 400);
  if ((await count()) !== base + 10) throw new Error("an ill-formed message body left an event behind");
}
