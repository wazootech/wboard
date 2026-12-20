import { expect, test } from "bun:test";
import { contentHashOf } from "@/core/seal/hash.ts";
import type { CheckpointSeal, SealScope } from "@/core/seal/types.ts";
import { EventLog } from "@/worker/event-log.ts";
import { saveRun } from "@/worker/run-tables.ts";
import type { RecaptureKv } from "@/worker/seal-recapture.ts";
import { handleSeals, SEALS_PATH, sealEvents } from "@/worker/seal-route.ts";
import { SealEvents } from "@/worker/seal-events.ts";
import { SealStore } from "@/worker/seal-store.ts";
import { draft, NOW } from "./fixtures/event-draft.ts";
import { memoryKv } from "./fixtures/memory-kv.ts";
import { memorySql } from "./fixtures/memory-sql.ts";
import { session } from "./fixtures/run-world.ts";
import { scope } from "./fixtures/seal-fixtures.ts";

const P = "prof_00000000-0000-0000-0000-000000000001";
const failed: Partial<SealScope> = {
  status: "error",
  failure: "github_unavailable",
  endRef: null,
  patchIdentity: null,
};

function world() {
  const sql = memorySql();
  const log = new EventLog(
    sql,
    () => "acme",
    () => NOW,
  );
  const store = new SealStore(sql, new SealEvents(log), () => NOW);
  const run = session({ state: "completed", endedBy: "adapter", endedAt: NOW + 500 });
  saveRun(sql, run, true);
  const memory = memoryKv();
  const kv: RecaptureKv = {
    ...memory,
    list: <T>({ prefix }: { prefix: string }) =>
      [...memory.map].filter(([key]) => key.startsWith(prefix)) as Iterable<[string, T]>,
  };
  const make = (id: string, scopes: SealScope[]): CheckpointSeal => {
    const base: CheckpointSeal = {
      id,
      org: "acme",
      delegationId: "dlg_seeded",
      runId: run.id,
      attemptId: null,
      parentSealId: null,
      supersedesSealId: null,
      definitionHash: null,
      providerEnd: "reported",
      scopes,
      noScopeReason: null,
      capturedAt: NOW + 1000,
      contentHash: "",
    };
    return { ...base, contentHash: contentHashOf(base) };
  };
  const call = (path: string, init?: RequestInit) =>
    handleSeals(new Request(`https://x${SEALS_PATH}${path}`, init), store, log, kv);
  const post = (path: string, body: unknown) => call(path, { method: "POST", body: JSON.stringify(body) });
  return { store, log, kv, run, make, call, post };
}

test("POST stores a seal, and GET ?run lists the run's seals", async () => {
  const { run, make, call, post } = world();
  const stored = make("s1", [scope()]);
  const res = await post("", stored);
  expect(res.status).toBe(200);
  expect(((await res.json()) as CheckpointSeal).id).toBe("s1");
  const listed = await call(`?run=${run.id}`);
  expect(((await listed.json()) as CheckpointSeal[]).map((s) => s.id)).toEqual(["s1"]);
});

test("GET ?since answers when seals began", async () => {
  const { store, call } = world();
  const body = (await (await call("?since")).json()) as { since: number };
  expect(body).toEqual({ since: store.since() });
  expect(typeof body.since).toBe("number");
});

test("GET ?unsettled lists ended runs with no seal, and ?rebuild rebuilds settlements", async () => {
  const { run, make, call, post } = world();
  const adapter = run.adapter;
  const before = (await (await call(`?unsettled=${adapter}&from=0`)).json()) as { id: string }[];
  expect(before.map((r) => r.id)).toEqual([run.id]);
  await post("", make("s1", [scope()]));
  const after = (await (await call(`?unsettled=${adapter}&from=0`)).json()) as unknown[];
  expect(after).toEqual([]);
  const rebuilt = (await (await call("?rebuild")).json()) as Record<string, { state: string }>;
  expect(rebuilt[run.id]?.state).toBe("evidence_settled");
});

test("GET with nothing named is 400, and GET <id>?superseded-by reads the replacement or null", async () => {
  const { make, call, post } = world();
  expect((await call("")).status).toBe(400);
  await post("", make("s1", [scope(failed)]));
  expect(await (await call("s1?superseded-by")).json()).toBeNull();
  await post("", make("s2", [scope()]));
  expect(((await (await call("s1?superseded-by")).json()) as CheckpointSeal).id).toBe("s2");
});

test("a refused seal is a 409 with its reason, and an unknown method is 405", async () => {
  const { make, call, post } = world();
  const bad = await post("", { ...make("s1", [scope()]), contentHash: "wrong" });
  expect(bad.status).toBe(409);
  expect(((await bad.json()) as { error: string }).error).toContain("content hash");
  expect((await call("", { method: "DELETE" })).status).toBe(405);
  expect((await call("s1", { method: "POST", body: "{}" })).status).toBe(405);
});

test("recapture: a failed run's request with a name is recorded, without one is 400", async () => {
  const { run, make, kv, call, post } = world();
  await post("", make("s1", [scope(failed)]));
  const nameless = await post(`${run.id}/recapture`, {});
  expect(nameless.status).toBe(400);
  expect(await call("?recaptures").then((r) => r.json())).toEqual([]);
  const named = await post(`${run.id}/recapture`, { by: P });
  expect(await named.clone().json()).toEqual({ requested: true });
  expect(named.status).toBe(200);
  const waiting = (await (await call("?recaptures")).json()) as { id: string }[];
  expect(waiting.map((r) => r.id)).toEqual([run.id]);
  // A stored replacement spends the request.
  await post("", make("s2", [scope()]));
  expect([...kv.list({ prefix: "recapture:" })]).toEqual([]);
});

test("rebuild ignores events that are not checkpoint events (#417)", async () => {
  const { log, run, call, store } = world();
  log.append(draft({}, run.id));
  expect(await (await call("?rebuild")).json()).toEqual({});
  // Each filter on its own: sealEvents drops the event before the route rebuilds, and rebuild drops it when fed raw.
  expect(sealEvents(log)).toEqual([]);
  expect(store.rebuild(log.range(0, 100))).toEqual({});
});

test("a capture that stores nothing new keeps the recapture request; a new seal clears it (#417)", async () => {
  const { run, make, kv, post } = world();
  await post("", make("s1", [scope(failed)]));
  await post(`${run.id}/recapture`, { by: P });
  const same = await post("", make("s2", [scope(failed)]));
  expect(((await same.json()) as CheckpointSeal).id).toBe("s1");
  expect([...kv.list({ prefix: "recapture:" })]).toHaveLength(1);
  await post("", make("s3", [scope()]));
  expect([...kv.list({ prefix: "recapture:" })]).toEqual([]);
});

test("recapture of a settled run is a 409", async () => {
  const { run, make, post } = world();
  await post("", make("s1", [scope()]));
  const res = await post(`${run.id}/recapture`, { by: P });
  expect(res.status).toBe(409);
});
