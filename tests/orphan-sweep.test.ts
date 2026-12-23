import { afterEach, expect, mock, spyOn, test } from "bun:test";
import type { DurableObjectState } from "@cloudflare/workers-types";
import { RETRACT_HARD_MS } from "@/backend/review-policy/retract.ts";
import { firstAttempt } from "@/core/attempt.ts";
import { PresenceObject } from "@/worker/durable-object.ts";
import worker from "@/worker/index.ts";
import { internalFor } from "@/worker/internal.ts";
import { sweepOrphans } from "@/worker/orphan-sweep.ts";
import { ORG_HEADER } from "@/worker/route.ts";
import { grantThrough } from "./fixtures/delegation-fixture.ts";
import { memorySql } from "./fixtures/memory-sql.ts";
import { session } from "./fixtures/run-world.ts";

const SECRET = "ef".repeat(32);
afterEach(() => mock.restore());

/** world is an org with one live run of a cloud backend under a delegation, which `retract` ends. */
async function world(org: string) {
  spyOn(console, "warn").mockImplementation(() => {});
  const sql = memorySql();
  const kv = new Map<string, unknown>();
  const store = {
    get: (k: string) => kv.get(k),
    put: (k: string, v: unknown) => void kv.set(k, v),
    delete: (k: string) => kv.delete(k),
    list: () => [],
  };
  const storage = { sql, transactionSync: sql.transactionSync, kv: store, setAlarm() {}, deleteAlarm() {} };
  const state = { storage, getWebSockets: () => [] } as unknown as DurableObjectState;
  const object = new PresenceObject(state, { SESSION_SECRET: SECRET });
  expect(await grantThrough(object, org, SECRET, "dlg_o", "acme/app#7")).toBe(true);
  const internal = internalFor(org, object);
  const run = session({ delegation: "dlg_o", adapter: "claude", nativeId: "n_1", state: "starting" });
  await internal.reserve({ ...run, attempts: [firstAttempt(run)] });
  const retract = async () => {
    const body = JSON.stringify({ retract: { reason: "x", by: "prof_00000000-0000-4000-8000-000000000042" } });
    const request = new Request("https://presence.internal/internal/delegations/dlg_o", { method: "PATCH", body });
    request.headers.set(ORG_HEADER, org);
    expect((await object.fetch(request)).status).toBe(200);
  };
  return { object, internal, run, retract, state: async () => (await internal.get(run.id))! };
}

test("an hour after its retraction, a run no backend here can stop is failed, never stopped", async () => {
  const w = await world("orphans");
  const leases: string[] = [];
  const internal = { ...w.internal, lease: async (action: string) => (leases.push(action), true) };
  const sweep = (later: number, adapters = ["host"]) => sweepOrphans(internal, adapters, Date.now() + later);
  await sweep(2 * RETRACT_HARD_MS);
  expect((await w.state()).state).toBe("starting");
  await w.retract();
  await sweep(RETRACT_HARD_MS - 1000);
  await sweep(2 * RETRACT_HARD_MS, ["host", "claude"]);
  expect((await w.state()).state).toBe("starting");
  await sweep(2 * RETRACT_HARD_MS);
  const reason = "retraction: no backend is configured here that can stop it";
  expect(await w.state()).toMatchObject({ state: "failed", reason });
  expect((await w.internal.delegationSpend("dlg_o"))?.reservedCents).toBe(0);
  expect(leases).toEqual(["release"]);
});

test("the cron runs the sweep when cloud sessions are not configured", async () => {
  const w = await world("acme");
  await w.retract();
  const clock = Date.now;
  spyOn(Date, "now").mockImplementation(() => clock() + 2 * RETRACT_HARD_MS);
  const work: Promise<unknown>[] = [];
  const env = { ORGS: "acme", PRESENCE: { getByName: () => w.object } } as unknown as Parameters<
    typeof worker.scheduled
  >[1];
  await worker.scheduled(undefined, env, { waitUntil: (p) => void work.push(p) });
  await Promise.all(work);
  expect((await w.state()).state).toBe("failed");
});

test("the retraction time is undefined for a delegation that was not retracted", async () => {
  const w = await world("orphan-times");
  expect(await w.internal.retractedAt!("dlg_o")).toBeUndefined();
  expect(await w.internal.retractedAt!("dlg_none")).toBeUndefined();
  await w.retract();
  expect(await w.internal.retractedAt!("dlg_o")).toBeNumber();
});
