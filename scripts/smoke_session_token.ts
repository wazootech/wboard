/**
 * smoke_session_token.ts drives a cloud session's wboard token (#131) through the Worker in Miniflare: it registers a
 * session in the acme PresenceObject, issues its token, sends a message and lists the MCP tools with it, then ends the
 * session and checks the same token is refused. The token is never printed.
 */

import type { Miniflare } from "miniflare";
import type { RunRecord } from "@/core/run.ts";
import { grantDelegation } from "./smoke_delegation.ts";
import { sessionTokenIssuer, sessionTokenKey } from "@/worker/session-token.ts";

function expect(ok: boolean, what: string): void {
  if (!ok) throw new Error(`session token: ${what}`);
}

const capabilities = {
  canPushMessage: true,
  canPollInbox: true,
  canInterrupt: false,
  canResume: false,
  reportsUsage: true,
  reportsCost: false,
  deliveryLatencyMs: 1_000,
};

/** driveSessionToken registers a cloud session, uses its token, ends the session, and checks the token stops working. */
export async function driveSessionToken(mf: Miniflare, origin: string, secret: string): Promise<void> {
  const namespace = await mf.getDurableObjectNamespace("PRESENCE");
  const stub = namespace.get(namespace.idFromName("acme"));
  const now = Date.now();
  const record: RunRecord = {
    id: "ws_smoke",
    task: "acme/app#11",
    userId: 7,
    pilot: "ada",
    githubActor: "ada",
    adapter: "fake",
    kind: "cloud",
    attempts: [],
    harness: "claude",
    model: "m",
    payer: "org",
    nativeId: "",
    delegation: "dlg_smoke_token",
    state: "starting",
    capabilities,
    budgetCents: 500,
    intentKey: "smoke-intent",
    startedAt: now,
    heartbeatAt: now,
  };
  const sessions = "https://presence.internal/internal/runs/";
  await grantDelegation(stub, secret, "dlg_smoke_token", record.task);
  const reserved = await stub.fetch(`${sessions}reserve`, { method: "POST", body: JSON.stringify(record) });
  expect(reserved.status === 201, `reserving got HTTP ${reserved.status}`);
  const key = await sessionTokenKey(secret);
  expect(key !== undefined, "the secret derived no key");
  const { token } = await sessionTokenIssuer(key!, "acme")(record);
  const call = (path: string, body: object) =>
    fetch(`${origin}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const note = { to: { kind: "person", id: "bob" }, kind: "note", body: "smoke", idempotencyKey: "st-1" };
  const sent = await call("/acme/v1/messages", note);
  expect(sent.status === 201, `sending got HTTP ${sent.status}`);
  const from = ((await sent.json()) as { from: { id: string } }).from.id;
  expect(from === record.id, "the message was not sent as the session");
  const listed = await call("/acme/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" });
  const tools = ((await listed.json()) as { result?: { tools: { name: string }[] } }).result?.tools ?? [];
  expect(
    tools.some((tool) => tool.name === "wboard_inbox"),
    "the MCP tools did not include wboard_inbox",
  );
  const settings = await fetch(`${origin}/acme/settings`, { headers: { authorization: `Bearer ${token}` } });
  expect(settings.status === 403, `settings answered the token with HTTP ${settings.status}`);
  const end = JSON.stringify({ move: { state: "stopped", endedBy: "stop" } });
  // The old prefix, until #329 removes it.
  await stub.fetch(`https://presence.internal/internal/sessions/${record.id}`, { method: "PATCH", body: end });
  const after = await call("/acme/v1/messages", { ...note, idempotencyKey: "st-2" });
  expect(after.status === 401, `an ended session's token got HTTP ${after.status}`);
}
