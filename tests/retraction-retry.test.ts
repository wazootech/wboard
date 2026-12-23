import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { startFixer } from "@/backend/review-policy/fixer.ts";
import { endRetracted, RETRACT_HARD_MS, stopIfEnded } from "@/backend/review-policy/retract.ts";
import type { DelegationId } from "@/core/delegation/types.ts";
import type { RunRecord } from "@/core/run.ts";
import { cloudStart } from "@/hosted/cloud-start.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
import type { Internal } from "@/worker/internal.ts";
import { ADA } from "./fixtures/delegation-fixture.ts";
import { FakeAdapter } from "./fixtures/fake-adapter.ts";
import { PR, world as reviewWorld } from "./fixtures/review-world.ts";
import { startWorld } from "./fixtures/start-world.ts";

const TASK = "acme/app#7";
const MODEL = "claude-sonnet-5-5";
beforeEach(() => void spyOn(console, "warn").mockImplementation(() => {}));
afterEach(() => mock.restore());

/** world is one started run and an Internal that records what ending it does. */
async function world() {
  const started = startWorld();
  await cloudStart(started.deps, TASK, MODEL);
  const run = started.store.forTask(TASK)[0]!;
  const lines: { session: string; endedAt?: number }[] = [];
  const leases: string[] = [];
  const internal: Internal = {
    ...started.deps.internal,
    recordSpend: async (line) => void lines.push(line),
    lease: async (action) => {
      leases.push(action);
      return true;
    },
    update: async (id, change) => started.store.update(id, change),
  };
  const adapter = started.deps.adapter as FakeAdapter;
  const failing = () => {
    adapter.stop = async () => {
      throw new Error("backend down");
    };
  };
  const state = () => started.store.get(run.id)!;
  return { ...started, run, internal, adapter, lines, leases, failing, state };
}

test("a failed stop keeps the run live with its lease until the limit, then fails it and records its spend once", async () => {
  const w = await world();
  w.failing();
  const at = 1_000;
  expect(await endRetracted(w.adapter, w.internal, w.run, at + RETRACT_HARD_MS, at)).toBe(false);
  expect(w.state().state).not.toBe("failed");
  expect([w.leases, w.lines]).toEqual([["renew"], []]);
  expect(await endRetracted(w.adapter, w.internal, w.run, at + RETRACT_HARD_MS + 1, at)).toBe(true);
  expect(w.state()).toMatchObject({ state: "failed", reason: "retraction: stopping it failed for 60 minutes" });
  expect(w.leases).toEqual(["renew", "release"]);
  expect(w.lines.map((line) => line.session)).toEqual([w.run.nativeId]);
  expect(w.lines[0]!.endedAt).toBeDefined();
});

test("a session the backend no longer has counts as stopped", async () => {
  const w = await world();
  w.adapter.stop = async () => {
    throw Object.assign(new Error("gone"), { status: 404 });
  };
  expect(await endRetracted(w.adapter, w.internal, w.run, 2_000, 1_000)).toBe(true);
  expect(w.state()).toMatchObject({ state: "stopped", reason: "retraction" });
});

test("a run with no adapter, or no session yet, is left live and records nothing", async () => {
  const w = await world();
  expect(await endRetracted(undefined, w.internal, w.run, 2_000, 1_000)).toBe(false);
  expect(await endRetracted(w.adapter, w.internal, { ...w.run, nativeId: "" }, 2_000, 1_000)).toBe(false);
  expect(w.state().state).toBe(w.run.state);
  expect([w.leases, w.lines]).toEqual([[], []]);
});

test("a failed usage read still ends the run and closes its spend as unknown", async () => {
  const w = await world();
  w.adapter.usage = async () => {
    throw new Error("no usage");
  };
  expect(await endRetracted(w.adapter, w.internal, w.run, 2_000, 1_000)).toBe(true);
  expect(w.lines).toMatchObject([{ session: w.run.nativeId, unknown: "usage", endedAt: 2_000 }]);
});

test("a session that starts after its delegation was retracted stays live when its stop fails", async () => {
  const w = await world();
  w.failing();
  const internal = { ...w.internal, retractedAt: async () => Date.now() };
  expect(await stopIfEnded(w.adapter, internal, w.state(), w.run.nativeId)).toBe(true);
  expect(w.state().state).not.toBe("stopped");
  expect(w.lines).toEqual([]);
});

test("a failed retraction read leaves a started session to sync", async () => {
  const w = await world();
  const internal = {
    ...w.internal,
    retractedAt: async (): Promise<number> => {
      throw new Error("down");
    },
  };
  expect(await stopIfEnded(w.adapter, internal, w.state(), w.run.nativeId)).toBe(false);
});

test("one run's failed retraction read does not stop sync from handling the others", async () => {
  const w = await world();
  await cloudStart(w.deps, "acme/app#8", MODEL);
  const [first, second] = [w.run, w.store.forTask("acme/app#8")[0]!];
  const internal: Internal = {
    ...w.internal,
    live: async () => [first, second],
    retractedAt: async (id) => {
      if (id === first.delegation) throw new Error("down");
      return Date.now();
    },
  };
  await syncOrg({ adapter: w.adapter, internal, now: () => Date.now() });
  expect(w.store.get(second.id)!.state).toBe("stopped");
  expect(w.state().state).not.toBe("stopped");
});

test("giving up while usage reads fail keeps the amount already known", async () => {
  const w = await world();
  w.adapter.usage = async () => {
    throw new Error("no usage");
  };
  const usage = {
    inputTokens: 1,
    outputTokens: 2,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    activeSeconds: 3,
    cents: 40,
  };
  await endRetracted(w.adapter, w.internal, { ...w.run, usage }, 2_000, 1_000);
  expect(w.lines).toMatchObject([{ session: w.run.nativeId, cents: 40 }]);
});

test("a Start during the retries says wboard is still stopping the run", async () => {
  const w = await world();
  const start = () => {
    w.now.at += 120_000;
    return cloudStart(w.deps, TASK, MODEL);
  };
  await expect(start()).rejects.toThrow(
    `stop run ${w.run.id}, the person who started it or an org admin can use Stop on its card`,
  );
  w.delegations.retract(w.run.delegation!, ADA, "wrong task");
  await expect(start()).rejects.toThrow(`still trying to stop run ${w.run.id}`);
});

test("sync leaves a run whose stop failed alone, and one whose ending throws does not stop the rest", async () => {
  const w = await world();
  await cloudStart(w.deps, "acme/app#8", MODEL);
  const second = w.store.forTask("acme/app#8")[0]!;
  const read: string[] = [];
  const status = w.adapter.status.bind(w.adapter);
  w.adapter.status = async (id) => (read.push(id), status(id));
  const internal: Internal = {
    ...w.internal,
    live: async () => [w.run, second],
    retractedAt: async () => Date.now(),
    lease: async (action, request) => {
      if (request.session === w.run.id) throw new Error(`${action} down`);
      return true;
    },
  };
  w.failing();
  await syncOrg({ adapter: w.adapter, internal, now: () => Date.now() });
  expect(read).toEqual([]);
  expect(w.state().state).not.toBe("stopped");
});

test("a Start whose late stop cannot be recorded leaves the run to sync", async () => {
  const w = await world();
  const internal: Internal = {
    ...w.internal,
    retractedAt: async () => Date.now(),
    update: async () => {
      throw new Error("registry down");
    },
  };
  expect(await stopIfEnded(w.adapter, internal, w.state(), w.run.nativeId)).toBe(true);
});

test("startFixer starts nothing under a retracted delegation", async () => {
  const w = reviewWorld({ state: "completed" }, {}, { maxWriteRuns: 3 });
  const delegation = w.delegation as DelegationId;
  const reviewer: RunRecord = {
    ...w.writer,
    id: "ws_rv",
    nativeId: "r_1",
    intentKey: "intent-rv",
    state: "completed",
    review: { pullRequest: PR, round: 1, writer: w.writer.id },
  };
  w.store.add(reviewer);
  w.ceiling.cents = 2000;
  w.delegations.retract(delegation, ADA, "wrong task");
  await startFixer(w.deps, reviewer, "BLOCKING: x", { token: "t", expiresAt: undefined });
  expect(w.store.forTask(w.writer.task).filter((run) => run.fixes)).toEqual([]);
});
