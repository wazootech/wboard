import { expect, test } from "bun:test";
import type { AgentAdapter } from "@/agent/contract.ts";
import { agentFor } from "@/agent/registry.ts";
import type { Running, RunResult } from "@/host/headless.ts";
import { stopRun } from "@/host/run.ts";
import { WATCH_LIMITS, watchRun } from "@/host/watch.ts";
import { claudeJson, hostWorld } from "./fixtures/host-world.ts";

/** The watcher against a run whose output and exit the test drives, for what a real program cannot time (#399). */

const limits = { startMs: 60, graceMs: 60, retryMs: 60, lookMs: 5 };
/** until waits for what the watcher does on its own time. */
const until = async (done: () => boolean) => {
  while (!done()) await wait(5);
};
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const adapter: Pick<AgentAdapter, "progress"> = {
  progress: (stdout) => (stdout.endsWith("FINAL") ? "finished" : stdout ? "started" : undefined),
};

/** fake is a run the test drives: what it has printed, whether it exited, and how often it was killed. */
function fake() {
  const state = { stdout: "", stderr: "", exited: false, kills: 0, forced: [] as boolean[] };
  let resolve: (result: RunResult) => void = () => {};
  const running: Running = {
    done: new Promise((r) => (resolve = r)),
    kill: (force) => void (state.kills++, state.forced.push(force === true)),
    exited: () => state.exited,
    output: () => state.stdout,
  };
  const end = (code: number, signal?: string) =>
    resolve({ code, stdout: state.stdout, stderr: state.stderr, ...(signal && { signal }) });
  return { state, running, end };
}

test("the limits are ten minutes to begin and 30 seconds to exit", () => {
  expect(WATCH_LIMITS).toEqual({ startMs: 600_000, graceMs: 30_000, retryMs: 5000, lookMs: 1000 });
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

test("a finished run wboard ends reads as exit 0, and a Stop then only tries again", async () => {
  const { state, running, end } = fake();
  const watched = watchRun(running, adapter, () => {}, { ...limits, retryMs: 60_000 });
  state.stdout = "FINAL";
  await until(() => state.kills === 1);
  stopRun("hr_1", new Map([["hr_1", watched.running]]));
  expect([state.kills, watched.stopped()]).toEqual([2, false]);
  end(143, "SIGTERM");
  expect(watched.settle(await watched.running.done)).toEqual({ code: 0, stdout: "FINAL", stderr: "" });
});

test("output printed after the final event while the run is ended keeps the exit code", async () => {
  const { state, running, end } = fake();
  const watched = watchRun(running, adapter, () => {}, limits);
  state.stdout = "FINAL";
  await until(() => state.kills === 1);
  state.stdout += " more";
  end(1);
  expect(watched.settle(await watched.running.done)?.code).toBe(1);
});

test("a program that outlives its kill is asked again, then forced, until it exits", async () => {
  const { state, running, end } = fake();
  watchRun(running, adapter, () => {}, limits);
  await until(() => state.kills === 4);
  expect(state.forced).toEqual([false, false, true, true]);
  state.exited = true;
  await wait(200);
  expect(state.kills).toBe(4);
  end(1);
});

test("every Stop of a program that stays alive tries again, and the run reads as stopped", async () => {
  const { state, running, end } = fake();
  const watched = watchRun(running, adapter, () => {}, { ...limits, startMs: 60_000, retryMs: 60_000 });
  const map = new Map([["hr_1", watched.running]]);
  for (let i = 0; i < 3; i++) stopRun("hr_1", map);
  expect(state.forced).toEqual([false, false, true]);
  expect([map.has("hr_1"), watched.stopped()]).toEqual([true, true]);
  end(1);
});

test("nothing is killed once the run is done", async () => {
  const { state, running, end } = fake();
  const watched = watchRun(running, adapter, () => {}, limits);
  end(0);
  await watched.running.done;
  await wait(200);
  expect(state.kills).toBe(0);
});

test("time the host slept is not the program's, before its start or after its end", async () => {
  for (const stdout of ["", "FINAL"]) {
    const { state, running, end } = fake();
    let time = 0;
    state.stdout = stdout;
    watchRun(
      running,
      adapter,
      () => {},
      { ...limits, startMs: 1000, graceMs: 1000 },
      () => time,
    );
    await wait(30);
    time += 3_600_000;
    await wait(50);
    expect(state.kills).toBe(0);
    const ticking = setInterval(() => (time += 10), 1);
    await until(() => state.kills > 0);
    clearInterval(ticking);
    end(0);
  }
});

test("work once seen is remembered, though later output shows none", async () => {
  const { state, running, end } = fake();
  let calls = 0;
  watchRun(running, { progress: () => (calls++ === 0 ? "started" : undefined) }, () => {}, limits);
  state.stdout = "x";
  await until(() => calls === 1);
  state.stdout = "xy";
  await wait(200);
  expect([calls, state.kills]).toEqual([2, 0]);
  end(0);
});

test("a progress that throws is logged once, and the run goes on unwatched", async () => {
  const { state, running, end } = fake();
  const logs: string[] = [];
  const throwing = () => {
    throw new TypeError("bad line");
  };
  const watched = watchRun(running, { progress: throwing }, (line) => void logs.push(line), limits);
  state.stdout = "x";
  await wait(100);
  state.stdout = "xy";
  await wait(100);
  expect([logs.length, state.kills]).toEqual([1, 0]);
  expect(logs[0]).toContain("TypeError");
  end(2);
  expect(watched.settle(await watched.running.done)?.code).toBe(2);
});

test("a run ended before any work leaves its stderr in the host's log, without secrets", async () => {
  const { state, running, end } = fake();
  const logs: string[] = [];
  const watched = watchRun(running, adapter, (line) => void logs.push(line), limits);
  const secret = ["gh", "p_", "Zq7".repeat(12)].join("");
  state.stderr = `sandbox setup failed for ${secret}`;
  await until(() => state.kills === 1);
  end(1);
  expect(watched.settle(await watched.running.done)).toBeUndefined();
  expect(logs.at(-1)).toContain("sandbox setup failed");
  expect(logs.join("\n")).not.toContain("Zq7Z");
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
      () => ({
        running: map,
        limits: { startMs: 1, graceMs: 1, retryMs: 1, lookMs: 1 },
        report: () => {},
        process: () => running,
      }),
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
