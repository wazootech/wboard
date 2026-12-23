import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import type { ChildProcess } from "node:child_process";
import { exitCode, start } from "@/core/proc/spawn.ts";
import { type Running, readOutput, type RunResult, runProcess } from "@/host/headless.ts";
import { OUTPUT_IDLE_MS, OUTPUT_MAX_MS, releaseOutput } from "@/host/output.ts";
import { LEFT_RUNNING, stopRun } from "@/host/run.ts";
import { hostWorld } from "./fixtures/host-world.ts";

/** HOLDER is a script whose child inherits only stdout and outlives it, after a report of about 2 MB. */
const HOLDER = join(import.meta.dir, "fixtures", "stdout-holder.cjs");
const realNode = () => Bun.spawnSync(["node", "-p", "process.execPath"]).stdout.toString().trim();
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** check says the whole report arrived while the other process still lived, then ends that process. */
const check = (result: RunResult) => {
  expect(result.code).toBe(0);
  expect(result.heldOpen).toBe(true);
  const [pid = "", filler, last] = readOutput(result.stdout).text.split("\n");
  expect(filler).toHaveLength(2_000_000);
  expect(last).toBe("WBOARD: DONE https://github.com/acme/app/pull/9");
  expect(pid).toMatch(/^[1-9]\d*$/);
  expect(() => process.kill(Number(pid), 0)).not.toThrow();
  process.kill(Number(pid));
};

describe("a process that inherits stdout and outlives the run", () => {
  const folder = mkdtempSync(join(tmpdir(), "wboard-stdout-"));
  const driver = join(folder, "stderr-driver.mjs");
  beforeAll(async () => {
    const entry = join(import.meta.dir, "fixtures", "stderr-driver.ts");
    const built = await Bun.build({ entrypoints: [entry], target: "node", outdir: folder, naming: "[name].mjs" });
    expect(built.success).toBe(true);
  });
  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  test("does not hold a run open under Bun, and the report arrives whole", async () => {
    check(await runProcess([process.execPath, HOLDER], process.cwd(), {}).done);
  }, 15_000);

  test("does not hold a run open under Node, and the report arrives whole", async () => {
    const child = start([realNode(), driver, HOLDER], { stdio: ["ignore", "pipe", "inherit"] });
    let output = "";
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => (output += chunk));
    expect(await exitCode(child)).toBe(0);
    check(JSON.parse(output) as RunResult);
  }, 15_000);
});

test("a stop after the program exits keeps the finished report", async () => {
  let running: Running | undefined;
  let result: Promise<RunResult> | undefined;
  const map = new Map<string, Running>();
  const world = hostWorld(
    () => "",
    {},
    undefined,
    () => ({
      running: map,
      report: () => {},
      process: () => {
        running = runProcess([process.execPath, HOLDER], process.cwd(), {});
        result = running.done;
        return running;
      },
    }),
  );
  const run = { type: "run", id: "hr_1", task: "acme/app#7", harness: "claude-code", by: "ada" } as const;
  world.deliver({ ...run, role: { kind: "writer" }, model: "claude-sonnet-5-5", budgetCents: 500 });
  while (!running?.exited?.()) await wait(10);
  stopRun("hr_1", map);
  expect(map.has("hr_1")).toBe(true);
  await world.settle();
  expect(world.toServer.at(-1)).toContain('"kind":"done"');
  check(await result!);
}, 15_000);

/** fakeChild is a child whose exit and output the test drives. */
const fakeChild = () => {
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
  child.stdout.resume();
  child.stderr.resume();
  return child;
};

test("output that keeps arriving after the exit is read, until the longest wait", async () => {
  const child = fakeChild();
  releaseOutput(child as unknown as ChildProcess, 300, 900);
  child.emit("exit");
  const started = Date.now();
  const writer = setInterval(() => !child.stdout.destroyed && child.stdout.write("."), 50);
  await wait(600);
  expect(child.stdout.destroyed).toBe(false);
  while (!child.stdout.destroyed) await wait(20);
  clearInterval(writer);
  expect(Date.now() - started).toBeGreaterThanOrEqual(900);
  expect(child.stderr.destroyed).toBe(true);
}, 5_000);

test("the default waits are 1 second of silence and 10 seconds in all", () => {
  expect([OUTPUT_IDLE_MS, OUTPUT_MAX_MS]).toEqual([1000, 10_000]);
});

test("output that closed by itself is left alone, even when the wait was already up", async () => {
  const child = fakeChild();
  const held = releaseOutput(child as unknown as ChildProcess, 20);
  child.emit("exit");
  // The same delay as the wait, set after it: it closes between the timer and the check the timer queued.
  setTimeout(() => child.emit("close"), 20);
  await wait(120);
  expect(child.stdout.destroyed).toBe(false);
  expect(held()).toBe(false);
});

test("a run that leaves its output held says so in the log", async () => {
  const lines: string[] = [];
  const world = hostWorld(
    () => "",
    {},
    undefined,
    () => ({
      log: (line) => void lines.push(line),
      report: () => {},
      process: () => ({ done: Promise.resolve({ code: 0, stdout: "", stderr: "", heldOpen: true }), kill: () => {} }),
    }),
  );
  const run = { type: "run", id: "hr_1", task: "acme/app#7", harness: "claude-code", by: "ada" } as const;
  world.deliver({ ...run, role: { kind: "writer" }, model: "claude-sonnet-5-5", budgetCents: 500 });
  await world.settle();
  expect(lines).toContain(`hr_1 on acme/app#7: ${LEFT_RUNNING}`);
});
