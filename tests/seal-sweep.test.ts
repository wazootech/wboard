import { expect, test } from "bun:test";
import { hostAdapter } from "@/backend/host-adapter.ts";
import { syncSession } from "@/worker/cloud-sync.ts";
import { knownDirectory } from "@/github/directory.ts";
import { sweepSeals } from "@/worker/seal-sweep.ts";
import { NOW } from "./fixtures/event-draft.ts";
import { down, gh, good, sealWorld } from "./fixtures/seal-world.ts";

test("the sweep seals runs that ended by lease lapse, retraction or never starting, and no others", async () => {
  gh.source = good();
  const { deps, put, store } = sealWorld();
  put("ws_lapse", { state: "lost", endedBy: "lease-expiry" });
  put("ws_retract", { state: "stopped", endedBy: "stop" });
  put("ws_never", { state: "failed", endedBy: "adapter", reason: "the session never started" });
  put("ws_legacy", { legacy: true });
  put("ws_review", { review: { writer: "ws_x" } } as never);
  put("ws_old", { endedAt: NOW - 1 });
  put("ws_host", { kind: "host" } as never);
  await sweepSeals(deps);
  for (const id of ["ws_lapse", "ws_retract", "ws_never", "ws_host"]) expect(store.forRun(id)).toHaveLength(1);
  for (const id of ["ws_legacy", "ws_review", "ws_old"]) expect(store.forRun(id)).toHaveLength(0);
  await sweepSeals(deps);
  expect(store.forRun("ws_lapse")).toHaveLength(1);
});

test("the sweep takes ten runs a tick and retries a missing seal until the deadline", async () => {
  gh.source = down();
  const { deps, put, store, clock } = sealWorld();
  for (let i = 0; i < 12; i++) put(`ws_${i}`);
  await sweepSeals(deps);
  const rows = Array.from({ length: 12 }, (_, i) => store.forRun(`ws_${i}`).length);
  expect(rows.reduce((a, b) => a + b)).toBe(10);
  clock.at += 31 * 60_000;
  await sweepSeals(deps);
  expect(store.forRun("ws_0").at(-1)?.scopes[0]?.status).toBe("error");
});

test("with review off, the sweep does nothing", async () => {
  gh.source = good();
  const { deps, put, store } = sealWorld({ review: false });
  put("ws_1");
  await sweepSeals(deps);
  expect(store.forRun("ws_1")).toHaveLength(0);
});

test("syncSession seals an ended writer inline", async () => {
  gh.source = good();
  const { deps, put, store } = sealWorld();
  const run = put("ws_1", { state: "running", endedAt: undefined, nativeId: "n1" });
  deps.adapter.usage = undefined;
  deps.adapter.stop = async () => {};
  deps.adapter.status = async () => ({ state: "idle", reason: "end_turn" }) as never;
  deps.internal.lease = async () => true;
  deps.internal.recordSpend = async () => {};
  deps.internal.update = async () => ({ ...run, state: "completed", endedAt: NOW + 500 }) as never;
  await syncSession(deps, run);
  expect(store.forRun("ws_1")).toHaveLength(1);
});

test("a seal asks for a token for the bare repository name", async () => {
  gh.source = good();
  const { deps, put, tokens } = sealWorld();
  put("ws_1");
  await sweepSeals(deps);
  expect(tokens).toEqual(["app"]);
});

test("syncSession stores the seal before it starts a review", async () => {
  gh.source = good();
  const { deps, put, calls } = sealWorld();
  const run = put("ws_1", { state: "running", endedAt: undefined, nativeId: "n1" });
  Object.defineProperty(deps.review, "policy", {
    get() {
      calls.push("review");
      return { mechanism: "none" };
    },
  });
  deps.adapter.usage = undefined;
  deps.adapter.stop = async () => {};
  deps.adapter.status = async () =>
    ({ state: "idle", reason: "end_turn", report: { kind: "done", detail: "acme/app#9" } }) as never;
  deps.internal.lease = async () => true;
  deps.internal.recordSpend = async () => {};
  deps.internal.update = async () => ({ ...run, state: "completed", endedAt: NOW + 500 }) as never;
  await syncSession(deps, run);
  expect(calls).toEqual(["seal", "review"]);
});

test("a failed seal write leaves syncSession succeeding, and the next tick seals the run", async () => {
  gh.source = good();
  const { deps, put, store, fail } = sealWorld();
  const ended = put("ws_1");
  const live = { ...ended, state: "running", endedAt: undefined, nativeId: "n1" } as typeof ended;
  deps.adapter.usage = undefined;
  deps.adapter.stop = async () => {};
  deps.adapter.status = async () => ({ state: "idle", reason: "end_turn" }) as never;
  deps.internal.lease = async () => true;
  deps.internal.recordSpend = async () => {};
  deps.internal.update = async () => ended as never;
  fail.seal = true;
  expect(await syncSession(deps, live)).toBe(true);
  expect(store.forRun("ws_1")).toHaveLength(0);
  fail.seal = false;
  await sweepSeals(deps);
  expect(store.forRun("ws_1")).toHaveLength(1);
});

test("the sweep seals a run of the host adapter", async () => {
  gh.source = good();
  const { deps, put, store } = sealWorld();
  deps.adapter = hostAdapter({ send: async () => {}, read: async () => ({}) as never, stop: async () => {} });
  put("ws_host", { adapter: "host" } as never);
  await sweepSeals(deps);
  expect(store.forRun("ws_host")).toHaveLength(1);
});

test("runs whose repository cannot be named are sealed, and never hold back the next one (#365)", async () => {
  gh.source = good();
  const { deps, put, store } = sealWorld();
  const reader = deps.review!.reader;
  deps.review!.reader = async (repo) => {
    const read = await reader(repo);
    // As the settings' own directory answers: a repository named `.` is not one.
    return repo === "." ? { ...read, directory: knownDirectory() } : read;
  };
  const bad = Array.from({ length: 10 }, (_, i) => `ws_bad${i}`);
  for (const id of bad) put(id, { task: "acme/.#7" });
  put("ws_good");
  await sweepSeals(deps);
  await sweepSeals(deps);
  for (const id of bad) expect(store.forRun(id).at(-1)?.scopes[0]?.status).toBe("missing");
  expect(store.forRun("ws_good").at(-1)?.scopes[0]?.status).toBe("ready");
});
