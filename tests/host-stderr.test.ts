import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exitCode, start } from "@/core/proc/spawn.ts";
import { type RunResult, runProcess } from "@/host/headless.ts";
import { OUTPUT_IDLE_MS } from "@/host/output.ts";
import { loggable, STDERR_LINES, STDERR_MAX, stderrTail } from "@/host/stderr.ts";

/** HOLDER is a script whose child inherits only stderr and outlives it. */
const HOLDER = join(import.meta.dir, "fixtures", "stderr-holder.cjs");

/**
 * realNode is the path of Node itself. A shim in front of it, as Volta's on Windows, can pass the run's stdout on to the
 * other process, which would test the shim instead.
 */
const realNode = () => Bun.spawnSync(["node", "-p", "process.execPath"]).stdout.toString().trim();

/** heldPid reads the other process's ID. It is checked because signalling process 0 would end the test run itself. */
const heldPid = (text: string): number => {
  expect(text).toMatch(/^[1-9]\d*$/);
  return Number(text);
};

const lines = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `line ${from + i}\n`);

describe("stderrTail", () => {
  test("keeps the last 20 lines, with or without a final newline", () => {
    const all = lines(1, 25).join("");
    const last = lines(26 - STDERR_LINES, 25).join("");
    expect(stderrTail(all)).toBe(last);
    expect(stderrTail(all.trimEnd())).toBe(last.trimEnd());
  });

  test("keeps the same lines when they arrive one at a time or split", () => {
    const chunks = lines(1, 25).flatMap((line) => [line.slice(0, 3), line.slice(3)]);
    const tail = chunks.reduce((kept, chunk) => stderrTail(kept + chunk), "");
    expect(tail).toBe(lines(6, 25).join(""));
  });

  test("keeps at most STDERR_MAX characters", () => {
    expect(stderrTail(`first\n${"x".repeat(STDERR_MAX)}end`)).toBe(`${"x".repeat(STDERR_MAX - 3)}end`);
  });
});

test("loggable writes control characters out and indents later lines", () => {
  expect(loggable("\u001b[31mred\u0007\r\nhr_9 failed\rover\u009b\u202e\u2028\tend")).toBe(
    "\\u{1b}[31mred\\u{7}\n  hr_9 failed\\u{d}over\\u{9b}\\u{202e}\\u{2028}\tend",
  );
});

test("runProcess keeps the stderr of a program that exits non-zero", async () => {
  const program = 'process.stderr.write("boom\\n"); process.exitCode = 1;';
  const run = runProcess([process.execPath, "-e", program], process.cwd(), {});
  expect(await run.done).toEqual({ code: 1, stdout: "", stderr: "boom\n" });
});

describe("a process that inherits stderr and outlives the run", () => {
  const folder = mkdtempSync(join(tmpdir(), "wboard-stderr-"));
  const driver = join(folder, "stderr-driver.mjs");
  beforeAll(async () => {
    const entry = join(import.meta.dir, "fixtures", "stderr-driver.ts");
    const built = await Bun.build({ entrypoints: [entry], target: "node", outdir: folder, naming: "[name].mjs" });
    expect(built.success).toBe(true);
  });
  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  /** check says the run ended while the other process still lived, then ends that process. */
  const check = (result: RunResult) => {
    expect(result).toMatchObject({ code: 3, stderr: "boom\n" });
    const pid = heldPid(result.stdout);
    expect(() => process.kill(pid, 0)).not.toThrow();
    process.kill(pid);
  };

  test("holds the pipe open, so the child's close event does not come", async () => {
    const child = start([process.execPath, HOLDER], { stdio: ["ignore", "pipe", "pipe"] });
    let pid = "";
    let closed = false;
    child.stdout?.on("data", (chunk) => (pid += chunk));
    child.stderr?.resume();
    const close = once(child, "close").then(() => (closed = true));
    await once(child, "exit");
    await new Promise((resolve) => setTimeout(resolve, OUTPUT_IDLE_MS));
    expect(closed).toBe(false);
    process.kill(heldPid(pid));
    await close;
  }, 15_000);

  test("does not hold a run open under Bun", async () => {
    check(await runProcess([process.execPath, HOLDER], process.cwd(), {}).done);
  }, 15_000);

  test("does not hold a run open under Node", async () => {
    const child = start([realNode(), driver, HOLDER], { stdio: ["ignore", "pipe", "inherit"] });
    let output = "";
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => (output += chunk));
    expect(await exitCode(child)).toBe(0);
    check(JSON.parse(output) as RunResult);
  }, 15_000);
});
