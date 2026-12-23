import { expect, test } from "bun:test";
import type { AgentAdapter } from "@/agent/contract.ts";
import { agentFor } from "@/agent/registry.ts";
import type { Running, RunResult } from "@/host/headless.ts";
import { stopRun } from "@/host/run.ts";
import { WATCH_LIMITS, watchRun } from "@/host/watch.ts";
import { claudeJson, hostWorld } from "./fixtures/host-world.ts";

/** The watcher against a run whose output and exit the test drives, for what a real program cannot time (#399). */

const limits = { startMs: 60, graceMs: 60, lookMs: 5 };
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const adapter: Pick<AgentAdapter, "progress"> = {
  progress: (stdout) => (stdout.endsWith("FINAL") ? "finished" : stdout ? "started" : undefined),
};

/** fake is a run the test drives: what it has printed, whether it exited, and how often it was killed. */
function fake() {
  const state = { stdout: "", exited: false, kills: 0 };
  let resolve: (result: RunResult) => void = () => {};
  const running: Running = {
    done: new Promise((r) => (resolve = r)),
    kill: () => void state.kills++,
    exited: () => state.exited,
    output: () => state.stdout,
  };
  const end = (code: number, signal?: string) =>
    resolve({ code, stdout: state.stdout, stderr: "", ...(signal && { signal }) });
  return { state, running, end };
}

test("the limits are ten minutes to begin and 30 seconds to exit", () => {
  expect(WATCH_LIMITS).toEqual({ startMs: 600_000, graceMs: 30_000, lookMs: 1000 });
});

test("output after the final event calls the end off", async () => {
  const { state, running, end } = fake();
  watchRun(running, adapter, () => {}, limits);
  state.stdout = "FINAL";
  await wait(20);
  state.stdout += " more";
  await wait(150);
  expect(state.kills).toBe(0);
  end(0);
});

test("a program that exits during the grace time is not killed and keeps its exit code", async () => {
  const { state, running, end } = fake();
  const watched = watchRun(running, adapter, () => {}, limits);
  state.stdout = "FINAL";
  await wait(20);
  state.exited = true;
  await wait(150);
  expect(state.kills).toBe(0);
  end(3);
  expect(watched.settle(await watched.running.done)?.code).toBe(3);
});

test("a finished run is killed once, reads as exit 0, and a later Stop leaves it its report", async () => {
  const { state, running, end } = fake();
  const watched = watchRun(running, adapter, () => {}, limits);
  state.stdout = "FINAL";
  await wait(200);
  expect(state.kills).toBe(1);
  const map = new Map([["hr_1", watched.running]]);
  stopRun("hr_1", map);
  expect(map.has("hr_1")).toBe(true);
  end(143, "SIGTERM");
  expect(watched.settle(await watched.running.done)).toEqual({ code: 0, stdout: "FINAL", stderr: "" });
});

test("a Stop ends the watching, so the run is not killed a second time", async () => {
  const { state, running, end } = fake();
  const watched = watchRun(running, adapter, () => {}, limits);
  stopRun("hr_1", new Map([["hr_1", watched.running]]));
  await wait(150);
  expect(state.kills).toBe(1);
  end(1);
});

test("a final event that arrives while a silent run is being ended is still read", async () => {
  const { state, running, end } = fake();
  const watched = watchRun(running, adapter, () => {}, limits);
  await wait(150);
  expect(state.kills).toBe(1);
  state.stdout = "FINAL";
  end(1);
  expect(watched.settle(await watched.running.done)).toMatchObject({ code: 0, stdout: "FINAL" });
});

test("output is read again only when more has arrived", async () => {
  const { state, running, end } = fake();
  let reads = 0;
  watchRun(running, { progress: () => (reads++, "started") }, () => {}, limits);
  state.stdout = "x";
  await wait(100);
  expect(reads).toBe(1);
  end(0);
});

for (const harness of ["claude-code", "other"]) {
  test(`a ${harness} run is never watched, however long it is silent`, async () => {
    expect(agentFor(harness).progress).toBeUndefined();
    const { state, running, end } = fake();
    const map = new Map<string, Running>();
    const world = hostWorld(
      () => "",
      {},
      { [harness]: ["agent", "{model}"] },
      () => ({ running: map, limits: { startMs: 1, graceMs: 1, lookMs: 1 }, report: () => {}, process: () => running }),
    );
    const run = { type: "run", id: "hr_1", task: "acme/app#7", harness, by: "ada" } as const;
    world.deliver({ ...run, role: { kind: "writer" }, model: "claude-sonnet-5-5", budgetCents: 500 });
    while (!map.has("hr_1")) await wait(5);
    await wait(100);
    expect(map.get("hr_1")).toBe(running);
    expect(state.kills).toBe(0);
    state.stdout = claudeJson("ok");
    end(0);
    await world.settle();
    expect(world.toServer.at(-1)).toContain('"reason":"end_turn"');
  });
}
