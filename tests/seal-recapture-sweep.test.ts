import { expect, test } from "bun:test";
import { CAPTURE_DEADLINE_MS } from "@/core/seal/rollup.ts";
import { clearRecapture, recaptureIds, type RecaptureKv, requestRecapture } from "@/worker/seal-recapture.ts";
import { latestSeal, SEAL_SWEEP_MAX, sealRun } from "@/worker/seal-run.ts";
import { sweepSeals } from "@/worker/seal-sweep.ts";
import { NOW } from "./fixtures/event-draft.ts";
import { memoryKv } from "./fixtures/memory-kv.ts";
import { down, gh, good, sealWorld } from "./fixtures/seal-world.ts";

const P = "prof_00000000-0000-0000-0000-000000000001";

/** failedWorld is a world with one run whose evidence failed, and the route's rules for a recapture request. */
async function failedWorld() {
  gh.source = down();
  const world = sealWorld();
  const run = world.put("ws_1");
  world.clock.at = NOW + 500 + CAPTURE_DEADLINE_MS;
  await sealRun(world.deps, run);
  const memory = memoryKv();
  const kv: RecaptureKv = {
    ...memory,
    list: <T>({ prefix }: { prefix: string }) =>
      [...memory.map].filter(([key]) => key.startsWith(prefix)) as Iterable<[string, T]>,
  };
  const { store } = world;
  // The same rules as the seal route: a forced seal passes the equal-scopes return, and only a new seal clears the request.
  world.deps.internal.recaptures = async () => recaptureIds(kv).flatMap((id) => store.run(id) ?? []);
  world.deps.internal.seal = async (seal, options) => {
    const before = latestSeal(store.forRun(seal.runId))?.id;
    const stored = store.capture(seal, options?.force);
    if (stored.id !== before) clearRecapture(kv, seal.runId);
    return stored;
  };
  return { ...world, run, kv };
}

test("a sweep recaptures a failed run, supersedes its seal and clears the request", async () => {
  const w = await failedWorld();
  const failed = latestSeal(w.store.forRun(w.run.id));
  expect(w.store.settlement(w.run, w.clock.at).state).toBe("settlement_failed");
  requestRecapture(w.store, w.kv, w.run.id, P, w.clock.at);
  gh.source = good();
  await sweepSeals(w.deps);
  const second = latestSeal(w.store.forRun(w.run.id));
  expect(second?.supersedesSealId).toBe(failed?.id);
  expect(w.store.settlement(w.run, w.clock.at).state).toBe("evidence_settled");
  expect(recaptureIds(w.kv)).toEqual([]);
});

test("a repeat failure is a new seal and a new settlement_failed, and the request is cleared", async () => {
  const w = await failedWorld();
  const count = () => w.log.range(0, 1000).filter((e) => e.kind === "checkpoint_settlement_recorded").length;
  const before = count();
  requestRecapture(w.store, w.kv, w.run.id, P, w.clock.at);
  await sweepSeals(w.deps);
  expect(w.store.forRun(w.run.id)).toHaveLength(2);
  expect(count()).toBe(before + 1);
  expect(recaptureIds(w.kv)).toEqual([]);
});

test("a recapture for another adapter's run is left for that adapter's sweep", async () => {
  const w = await failedWorld();
  const other = w.put("ws_2", { adapter: "someone-else" });
  w.kv.put(`recapture:${other.id}`, { by: P, at: w.clock.at });
  gh.source = good();
  await sweepSeals(w.deps);
  expect(w.store.forRun(other.id)).toHaveLength(0);
  expect(recaptureIds(w.kv)).toEqual([other.id]);
});

test("requests that keep failing leave half the slots to other runs, and each gets a turn", async () => {
  const w = await failedWorld();
  const asked = Array.from({ length: 12 }, (_, n) => w.put(`ws_stuck_${n}`));
  const fresh = Array.from({ length: 6 }, (_, n) => w.put(`ws_fresh_${n}`));
  w.deps.internal.recaptures = async () => asked;
  const tried: string[] = [];
  const store = w.deps.internal.seal!;
  w.deps.internal.seal = async (seal, options) => {
    tried.push(seal.runId);
    if (options?.force) throw new Error("storage down");
    return store(seal, options);
  };
  w.deps.internal.unsettled = async () => fresh.filter((run) => w.store.forRun(run.id).length === 0);
  gh.source = good();
  await sweepSeals(w.deps);
  expect(tried).toHaveLength(SEAL_SWEEP_MAX);
  expect(tried.filter((id) => id.startsWith("ws_fresh"))).toHaveLength(SEAL_SWEEP_MAX / 2);
  for (let tick = 1; tick < asked.length; tick++) {
    w.clock.at += 60_000;
    await sweepSeals(w.deps);
  }
  expect(new Set(tried.filter((id) => id.startsWith("ws_stuck"))).size).toBe(asked.length);
});

test("with no other run waiting, requests take every slot, and a run asked for is not sealed twice", async () => {
  const w = await failedWorld();
  const asked = Array.from({ length: 12 }, (_, n) => w.put(`ws_stuck_${n}`));
  w.deps.internal.recaptures = async () => asked;
  const tried: string[] = [];
  w.deps.internal.seal = async (seal) => {
    tried.push(seal.runId);
    throw new Error("storage down");
  };
  w.deps.internal.unsettled = async () => [];
  await sweepSeals(w.deps);
  expect(tried).toHaveLength(SEAL_SWEEP_MAX);
  tried.length = 0;
  w.deps.internal.unsettled = async () => asked;
  // A time whose turn starts at the first request, which is also first among the others.
  w.clock.at = Math.ceil(w.clock.at / (60_000 * asked.length)) * 60_000 * asked.length;
  await sweepSeals(w.deps);
  expect(new Set(tried).size).toBe(tried.length);
});
