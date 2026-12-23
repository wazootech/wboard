import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { AgentAdapter } from "@/agent/contract.ts";
import { agentFor } from "@/agent/registry.ts";
import { NEVER_BEGAN } from "@/core/scm/host-failures.ts";
import { type Running, runProcess } from "@/host/headless.ts";
import { stopRun } from "@/host/run.ts";
import type { WatchLimits } from "@/host/watch.ts";
import { claudeJson, hostWorld } from "./fixtures/host-world.ts";

/** A whole run on the host with an adapter that has `progress` (#399), on a real program that hangs. */

const AGENT = join(import.meta.dir, "fixtures", "hanging-agent.ts");
// An adapter that reads plain output, given a `progress` of the test's own.
const adapter = agentFor("claude-code");
const original: AgentAdapter["progress"] = adapter.progress;
const DONE = "WBOARD: DONE https://github.com/acme/app/pull/9";

beforeEach(() => {
  adapter.progress = (stdout) => {
    if (stdout.includes("FINAL") || stdout.includes('"type":"result"')) return "finished";
    return stdout.includes("WORKING") ? "started" : undefined;
  };
});
afterEach(() => {
  adapter.progress = original;
});

/** world runs one writer whose program is the hanging agent printing `lines`. */
function world(lines: string[], limits: WatchLimits) {
  const logs: string[] = [];
  const running = new Map<string, Running>();
  let program: Running | undefined;
  const host = hostWorld(
    () => "",
    {},
    { "claude-code": ["claude", "-p"] },
    () => ({
      running,
      limits,
      report: () => {},
      log: (line) => void logs.push(line),
      process: () => (program = runProcess([process.execPath, AGENT, ...lines], process.cwd(), {})),
    }),
  );
  const run = { type: "run", id: "hr_1", task: "acme/app#7", harness: "claude-code", by: "ada" } as const;
  host.deliver({ ...run, role: { kind: "writer" }, model: "gpt-6-luna", budgetCents: 500 });
  const end = async () => {
    await host.settle();
    return JSON.parse(host.toServer.at(-1)!) as { reason: string; failed?: boolean; report?: unknown };
  };
  return { end, logs, running, program: () => program };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const quick = { startMs: 30_000, graceMs: 200, retryMs: 5000, lookMs: 20 };
const impatient = { ...quick, startMs: 1500 };

test("a run that never begins is ended and says what to do", async () => {
  const { end, logs, program } = world(["launched"], impatient);
  expect(await end()).toMatchObject({ reason: NEVER_BEGAN, failed: true });
  expect(program()!.exited!()).toBe(true);
  expect(logs.join("\n")).toContain("showed no work in time");
}, 20_000);

test("a run that shows work is not held to the start limit", async () => {
  const { end, running, program } = world(["WORKING"], { ...impatient, startMs: 600 });
  while (!program()?.output!().includes("WORKING")) await wait(20);
  await wait(900);
  expect(program()!.exited!()).toBe(false);
  stopRun("hr_1", running);
  expect(await end()).toMatchObject({ reason: "stopped", failed: true });
}, 20_000);

test("a finished program that never exits is ended, and the run is not failed for it", async () => {
  const { end, logs } = world(["FINAL"], quick);
  const status = await end();
  expect(status.reason).toBe("end_turn");
  expect(status.failed).toBeUndefined();
  expect(logs.join("\n")).toContain("after its final event");
}, 20_000);

test("a finished program's report is read after wboard ends it", async () => {
  const { end } = world(["FINAL", DONE], quick);
  expect(await end()).toMatchObject({ reason: "end_turn", report: { kind: "done" } });
}, 20_000);

test("ending a finished program does not hide that the run failed", async () => {
  const failed = claudeJson("boom").replace('"is_error":false', '"is_error":true');
  const { end } = world([failed], quick);
  expect(await end()).toMatchObject({ failed: true, reason: "claude-code ended in an error (exit code 0)" });
}, 20_000);

test("a Stop during the grace time still stops the run", async () => {
  const { end, running, program } = world(["FINAL"], { ...quick, graceMs: 30_000 });
  while (!program()?.output!().includes("FINAL")) await wait(20);
  stopRun("hr_1", running);
  expect(await end()).toMatchObject({ reason: "stopped", failed: true });
}, 20_000);

test("a forced kill ends a program that ignores being asked", async () => {
  const running = runProcess([process.execPath, AGENT, "WORKING"], process.cwd(), {});
  while (!running.output!().includes("WORKING")) await wait(20);
  running.kill();
  running.kill(true);
  expect((await running.done).code).not.toBe(0);
}, 20_000);
