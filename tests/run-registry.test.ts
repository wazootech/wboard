import { describe, expect, test } from "bun:test";
import { nextState, stateFromNative } from "@/core/lifecycle.ts";
import type { RunRecord } from "@/core/run.ts";
import { RunStore } from "@/worker/runs.ts";
import type { Projected } from "@/core/log/inputs.ts";
import { handleRuns, RUNS_PATH } from "@/worker/runs-route.ts";
import { FakeAdapter } from "./fixtures/fake-adapter.ts";
import { memorySql, SEEDED } from "./fixtures/memory-sql.ts";

const session = (over: Partial<RunRecord> = {}): RunRecord => ({
  id: "ws_1",
  task: "acme/app#7",
  userId: 42,
  pilot: "ada",
  adapter: "fake",
  kind: "cloud",
  attempts: [],
  harness: "claude",
  model: "model-a",
  payer: "org",
  nativeId: "fake_1",
  githubActor: "ada",
  state: "running",
  capabilities: new FakeAdapter().capabilities,
  budgetCents: 500,
  delegation: SEEDED,
  intentKey: "intent-1",
  startedAt: 1_000,
  heartbeatAt: 1_000,
  ...over,
});

describe("lifecycle", () => {
  test("backend readings map to lifecycle states", () => {
    expect(stateFromNative({ state: "starting" })).toBe("starting");
    expect(stateFromNative({ state: "running" })).toBe("running");
    expect(stateFromNative({ state: "idle", reason: "end_turn" })).toBe("waiting");
    expect(stateFromNative({ state: "idle", reason: "requires_action" })).toBe("blocked");
    expect(stateFromNative({ state: "idle", reason: "budget_reached" })).toBe("blocked");
    expect(stateFromNative({ state: "idle", reason: "retries_exhausted" })).toBe("failed");
    expect(stateFromNative({ state: "idle", reason: "end_turn" }, true)).toBe("stopped");
    expect(stateFromNative({ state: "ended" })).toBe("completed");
    expect(stateFromNative({ state: "ended", failed: true })).toBe("failed");
  });

  test("a final state never changes, and a final move records what ended it", () => {
    expect(nextState("lost", { state: "running" })).toBeUndefined();
    expect(nextState("running", { state: "running" })).toBeUndefined();
    expect(nextState("running", { state: "waiting" })).toEqual({ state: "waiting" });
    expect(nextState("running", { state: "completed" })).toEqual({ state: "completed", endedBy: "adapter" });
  });
});

describe("the run registry", () => {
  test("a released task completes its session, and the record outlives the lease", () => {
    const store = new RunStore(memorySql(), () => 5_000);
    store.add(session());
    const [ended] = store.endForTask("acme/app#7", "release");
    expect(ended).toMatchObject({ state: "completed", endedBy: "release", endedAt: 5_000 });
    expect(store.get("ws_1")?.state).toBe("completed");
    expect(store.live()).toEqual([]);
  });

  test("a lapsed lease marks a silent session lost, never completed", () => {
    const store = new RunStore(memorySql());
    store.add(session());
    store.add(session({ id: "ws_0", intentKey: "intent-0", state: "failed", startedAt: 500 }));
    const ended = store.endForTask("acme/app#7", "lease-expiry");
    expect(ended.map((record) => [record.id, record.state, record.endedBy])).toEqual([
      ["ws_1", "lost", "lease-expiry"],
    ]);
    expect(store.forTask("acme/app#7").map((record) => record.state)).toEqual(["failed", "lost"]);
  });

  test("a late reading cannot revive an ended session", () => {
    const store = new RunStore(memorySql());
    store.add(session({ state: "stopped", endedBy: "stop" }));
    expect(store.update("ws_1", { move: { state: "running" } })).toMatchObject({ state: "stopped", endedBy: "stop" });
  });

  test("one intent key names one session", () => {
    const store = new RunStore(memorySql());
    store.add(session());
    expect(store.byIntent("intent-1")?.id).toBe("ws_1");
    expect(() => store.add(session({ id: "ws_2" }))).toThrow();
    expect(store.get("ws_2")).toBeUndefined();
    expect(store.get("ws_1")?.intentKey).toBe("intent-1");
  });

  test("the internal route registers, reads, and updates sessions", async () => {
    const store = new RunStore(memorySql());
    const at = (path: string, init?: RequestInit) =>
      handleRuns(new Request(`https://presence.internal${RUNS_PATH}${path}`, init), store);
    expect((await at("reserve", { method: "POST", body: JSON.stringify(session()) })).status).toBe(201);
    const bad = await at("reserve", { method: "POST", body: "{}" });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toBe("bad run record");
    // There is no bare add: a run enters only through a reservation (#265).
    expect((await at("", { method: "POST", body: JSON.stringify(session({ id: "ws_9" })) })).status).toBe(405);
    expect(((await (await at("ws_1")).json()) as RunRecord).task).toBe("acme/app#7");
    const moved = await at("ws_1", { method: "PATCH", body: JSON.stringify({ move: { state: "waiting" } }) });
    expect(((await moved.json()) as RunRecord).state).toBe("waiting");
    expect(((await (await at("?live")).json()) as RunRecord[]).length).toBe(1);
    expect((await at("?task=acme%2Fapp%237")).status).toBe(200);
    const reviews = (await (await at("?reviews")).json()) as Projected<Record<string, unknown>>;
    expect(reviews.cursor).toBe(0);
    expect(reviews.data).toEqual({});
    expect(reviews.inputs.registry?.tasks).toBe(0);
    expect(reviews.inputs.presence).toBeUndefined();
    const missing = await at("nope");
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as { error: string }).error).toBe("no such run");
  });
});

describe("idempotent Start", () => {
  const reserve = (store: RunStore, record: RunRecord) =>
    handleRuns(
      new Request(`https://presence.internal${RUNS_PATH}reserve`, {
        method: "POST",
        body: JSON.stringify(record),
      }),
      store,
    );

  test("repeating a Start returns the same session and pays for nothing new", async () => {
    const store = new RunStore(memorySql());
    const first = await reserve(store, session({ nativeId: "" }));
    expect(first.status).toBe(201);
    expect(((await first.json()) as { session: RunRecord }).session.state).toBe("starting");
    const again = await reserve(store, session({ id: "ws_2", nativeId: "" }));
    expect(again.status).toBe(200);
    expect(((await again.json()) as { session: RunRecord }).session.id).toBe("ws_1");
    expect(store.forTask("acme/app#7")).toHaveLength(1);
  });

  test("racing Starts for one task leave one session and a clear conflict", async () => {
    const store = new RunStore(memorySql());
    const responses = await Promise.all(
      [1, 2, 3].map((n) => reserve(store, session({ id: `ws_${n}`, intentKey: `intent-${n}`, nativeId: "" }))),
    );
    expect(responses.map((response) => response.status).sort()).toEqual([201, 409, 409]);
    expect(store.live()).toHaveLength(1);
  });

  test("a task is free again once its session ends", async () => {
    const store = new RunStore(memorySql());
    await reserve(store, session({ nativeId: "" }));
    store.endForTask("acme/app#7", "lease-expiry");
    expect((await reserve(store, session({ id: "ws_2", intentKey: "intent-2" }))).status).toBe(201);
  });

  test("a reserved session learns its backend ID once", () => {
    const store = new RunStore(memorySql());
    store.add(session({ nativeId: "" }));
    expect(store.update("ws_1", { nativeId: "native_1" })?.nativeId).toBe("native_1");
    expect(store.update("ws_1", { nativeId: "native_2" })?.nativeId).toBe("native_1");
  });
});
