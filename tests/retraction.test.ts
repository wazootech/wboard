import { expect, test } from "bun:test";
import type { DurableObjectState } from "@cloudflare/workers-types";
import type { SessionRecord } from "@/core/session.ts";
import { delegationActions } from "@/hosted/delegation-actions.ts";
import { createHosted } from "@/hosted/index.ts";
import { PresenceObject } from "@/worker/durable-object.ts";
import { internalFor } from "@/worker/internal.ts";
import { type PresenceStub, routeToOrg } from "@/worker/route.ts";
import { sessionTokenIssuer, sessionTokenKey } from "@/worker/session-token.ts";
import { grantThrough } from "./fixtures/delegation-fixture.ts";
import { FakeAdapter } from "./fixtures/fake-adapter.ts";
import { memorySql } from "./fixtures/memory-sql.ts";

const SECRET = "ef".repeat(32);
const H = "https://board.test";
const key = (await sessionTokenKey(SECRET))!;

function fakeState(kv: Map<string, unknown>): DurableObjectState {
  const sql = memorySql();
  const storage = {
    sql,
    transactionSync: sql.transactionSync,
    kv: { get: (name: string) => kv.get(name), put: (name: string, value: unknown) => kv.set(name, value) },
    setAlarm() {},
    deleteAlarm() {},
  };
  return { storage, getWebSockets: () => [], acceptWebSocket() {} } as unknown as DurableObjectState;
}

const stub: PresenceStub = new PresenceObject(fakeState(new Map()), { SESSION_SECRET: SECRET });
const env = { GITHUB_CLIENT_ID: "Iv1.test", GITHUB_CLIENT_SECRET: "shh", SESSION_SECRET: SECRET };
const orgs = new Set(["acme"]);
const hosted = await createHosted(
  env,
  orgs,
  () => stub,
  () => stub,
);
const send = (request: Request) => routeToOrg(request, orgs, (_org, inner) => stub.fetch(inner), hosted);

async function liveRun(adapter: FakeAdapter): Promise<SessionRecord> {
  const task = "acme/app#9";
  const record: SessionRecord = {
    id: "ws_r1",
    task,
    userId: 42,
    pilot: "ada",
    adapter: adapter.id,
    harness: "claude",
    model: "model-a",
    payer: "org",
    nativeId: "fake_r1",
    githubActor: "ada",
    state: "starting",
    capabilities: adapter.capabilities,
    budgetCents: 500,
    delegation: "dlg_r1",
    intentKey: "intent-r1",
    startedAt: Date.now(),
    heartbeatAt: Date.now(),
  };
  expect(await grantThrough(stub, "acme", SECRET, "dlg_r1", task)).toBe(true);
  const internal = internalFor("acme", stub);
  await internal.reserve(record);
  return (await internal.update(record.id, { move: { state: "running" } }))!;
}

test("retracting stops the live run, refuses its token on the next use, and leaves the run readable", async () => {
  const adapter = new FakeAdapter();
  const record = await liveRun(adapter);
  const { token } = await sessionTokenIssuer(key, "acme")(record);
  const asSession = () => send(new Request(`${H}/acme/v1/sessions`, { headers: { authorization: `Bearer ${token}` } }));
  expect((await asSession()).status).toBe(200);

  const stops: string[] = [];
  adapter.stop = async (id: string) => void stops.push(id);
  const actions = delegationActions({
    org: "acme",
    presence: stub,
    session: { login: "ada", userId: 42, accessToken: "t" },
    // GitHub says the signed-in person owns the org, so the retraction is allowed.
    fetch: async () => Response.json({ role: "admin", state: "active" }),
    adapters: [adapter],
  });
  const view = await actions.retract("dlg_r1", "wrong task");
  expect(view.status).toBe("retracted");

  expect(stops).toEqual(["fake_r1"]);
  const ended = await internalFor("acme", stub).get(record.id);
  expect(ended?.state).toBe("stopped");
  expect(ended?.reason).toBe("retraction");
  expect((await asSession()).status).toBe(401);
  expect((await actions.one("dlg_r1"))?.runs.map((r) => r.id)).toEqual([record.id]);
});
