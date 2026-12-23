import { expect, test } from "bun:test";
import type { DurableObjectState } from "@cloudflare/workers-types";
import type { RunRecord } from "@/core/run.ts";
import { delegationActions } from "@/hosted/delegation-actions.ts";
import { stopIfEnded } from "@/backend/review-policy/retract.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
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

async function liveRun(
  adapter: FakeAdapter,
  delegation = "dlg_r1",
  id = "ws_r1",
  task = "acme/app#9",
): Promise<RunRecord> {
  const record: RunRecord = {
    id,
    task,
    userId: 42,
    pilot: "ada",
    adapter: adapter.id,
    kind: "cloud",
    attempts: [],
    harness: "claude",
    model: "model-a",
    payer: "org",
    nativeId: "fake_r1",
    githubActor: "ada",
    state: "starting",
    capabilities: adapter.capabilities,
    budgetCents: 500,
    delegation,
    intentKey: `intent-${id}`,
    startedAt: Date.now(),
    heartbeatAt: Date.now(),
  };
  expect(await grantThrough(stub, "acme", SECRET, delegation, task)).toBe(true);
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

const usage = {
  inputTokens: 1,
  outputTokens: 2,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  activeSeconds: 3,
  cents: 120,
};

function actionsFor(adapter: FakeAdapter) {
  return delegationActions({
    org: "acme",
    presence: stub,
    session: { login: "ada", userId: 42, accessToken: "t" },
    fetch: async () => Response.json({ role: "admin", state: "active" }),
    adapters: [adapter],
  });
}

test("retraction settles the incurred spend and releases the reservation", async () => {
  const adapter = new FakeAdapter();
  adapter.usage = async () => usage;
  adapter.stop = async () => {};
  const record = await liveRun(adapter, "dlg_s1", "ws_s1", "acme/app#10");
  const internal = internalFor("acme", stub);
  expect((await internal.delegationSpend("dlg_s1"))?.reservedCents).toBe(500);
  await actionsFor(adapter).retract("dlg_s1", "wrong task");
  const spend = await internal.delegationSpend("dlg_s1");
  expect(spend?.settledCents).toBe(120);
  expect(spend?.reservedCents).toBe(0);
  expect(spend?.unknownRuns).toBe(0);
  expect((await internal.get(record.id))?.usage?.cents).toBe(120);
});

test("a failed stop is retried by the next sync, which then ends the run stopped", async () => {
  const adapter = new FakeAdapter();
  adapter.usage = async () => usage;
  let fail = true;
  const stops: string[] = [];
  adapter.stop = async (id: string) => {
    stops.push(id);
    if (fail) throw new Error("backend down");
  };
  const record = await liveRun(adapter, "dlg_f1", "ws_f1", "acme/app#11");
  const internal = internalFor("acme", stub);
  await actionsFor(adapter).retract("dlg_f1", "wrong task");
  expect((await internal.get(record.id))?.state).toBe("running");
  fail = false;
  await syncOrg({ adapter, internal, now: () => Date.now() });
  const ended = await internal.get(record.id);
  expect(stops).toEqual(["fake_r1", "fake_r1"]);
  expect(ended?.state).toBe("stopped");
  expect(ended?.reason).toBe("retraction");
  expect((await internal.delegationSpend("dlg_f1"))?.settledCents).toBe(120);
});

test("a session that starts after its retraction is stopped, and nothing new starts under it", async () => {
  const adapter = new FakeAdapter();
  const stops: string[] = [];
  adapter.stop = async (id: string) => void stops.push(id);
  const record = await liveRun(adapter, "dlg_l1", "ws_l1", "acme/app#12");
  const internal = internalFor("acme", stub);
  await actionsFor(adapter).retract("dlg_l1", "wrong task");
  expect((await internal.get(record.id))?.state).toBe("stopped");
  // The start finishes late and writes its native ID on the ended record: that session is stopped.
  const late = await internal.update(record.id, { nativeId: "late" });
  expect(await stopIfEnded(adapter, internal, late, "late")).toBe(true);
  expect(stops).toContain("late");
  // No new run may be reserved under the retracted delegation, and the earlier runs stay readable.
  const next = { ...record, id: "ws_l3", intentKey: "intent-l3", nativeId: "", state: "starting" as const };
  const again = await internal.reserve(next).catch(() => ({ refused: true }));
  expect(JSON.stringify(again)).not.toContain('"session"');
  expect((await actionsFor(adapter).one("dlg_l1"))?.runs.map((r) => r.id)).toEqual(["ws_l1"]);
});
