import { describe, expect, test } from "bun:test";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { StartOptions } from "@/core/proc/spawn.ts";
import { awakeCommand, keepingAwake } from "@/host/keep-awake.ts";
import { handleRun, type RunDeps } from "@/host/run.ts";
import type { RunMessage } from "@/presence/run-wire.ts";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

class FakeHelper extends EventEmitter {
  stdin = new PassThrough();
  killed = false;
  kill = () => (this.killed = true);
}

/** world wraps a fake run handler; each run ends when its `end` is called, rejecting if asked. */
function world(platform: NodeJS.Platform = "linux", missing = false) {
  const helpers: FakeHelper[] = [];
  const started: { argv: string[]; options: StartOptions }[] = [];
  const lines: string[] = [];
  const ends: ((error?: Error) => void)[] = [];
  const go = keepingAwake(
    () => new Promise<void>((resolve, reject) => ends.push((error) => (error ? reject(error) : resolve()))),
    (line) => lines.push(line),
    {
      platform,
      pid: 42,
      start: (argv, options) => {
        started.push({ argv, options });
        if (missing) throw new Error(`${argv[0]}: command not found`);
        const helper = new FakeHelper();
        helpers.push(helper);
        return helper as unknown as ChildProcess;
      },
    },
  );
  const end = async (index: number, error?: Error) => {
    ends[index]?.(error);
    await tick();
  };
  return { go, end, helpers, started, lines };
}

const KEEPING = "keeping the computer awake while runs are live";
const STOPPED = "no longer keeping the computer awake";
const could = (why: string) => `could not keep the computer awake (${why}); it may sleep during runs`;

describe("keeping the computer awake (#432)", () => {
  test("one helper lives from the first run to the end of the last", async () => {
    const w = world();
    void w.go();
    void w.go();
    expect(w.started).toHaveLength(1);
    await w.end(0);
    expect(w.helpers[0]?.killed).toBe(false);
    await w.end(1);
    expect(w.helpers[0]?.killed).toBe(true);
    expect(w.helpers[0]?.stdin.writableEnded).toBe(true);
    // The kill makes the helper exit, which is not a failure.
    w.helpers[0]?.emit("exit", null);
    void w.go();
    expect(w.started).toHaveLength(2);
    expect(w.lines).toEqual([KEEPING, STOPPED, KEEPING]);
  });

  test("a run that rejects still releases the helper, and its error reaches the caller", async () => {
    const w = world();
    const run = w.go();
    const caught = run.catch((error: Error) => error.message);
    await w.end(0, new Error("lost"));
    expect(await caught).toBe("lost");
    expect(w.helpers[0]?.killed).toBe(true);
  });

  test("each helper ends itself when the host is gone", () => {
    expect(awakeCommand("darwin", 42)).toEqual(["caffeinate", "-i", "cat"]);
    expect(awakeCommand("linux", 42)).toContain("--what=idle:sleep");
    expect(awakeCommand("linux", 42)).toContain("--mode=block");
    expect(awakeCommand("linux", 42)?.at(-1)).toBe("cat");
    const script = awakeCommand("win32", 42)?.at(-1);
    // ES_CONTINUOUS | ES_SYSTEM_REQUIRED, and a refused request ends the helper as a failure.
    expect(script).toContain("SetThreadExecutionState(2147483649) -eq 0) { exit 1 }");
    expect(script).toEndWith("Wait-Process -Id 42");
    for (const platform of ["linux", "darwin", "win32"] as const) {
      const w = world(platform);
      void w.go();
      const stdin = platform === "win32" ? "ignore" : "pipe";
      expect(w.started[0]?.options.stdio).toEqual([stdin, "ignore", "ignore"]);
    }
  });

  test("a helper that exits in a run is tried again at the next first run, and logged once", async () => {
    const w = world("darwin");
    void w.go();
    w.helpers[0]?.emit("exit", 1);
    await w.end(0);
    void w.go();
    w.helpers[1]?.emit("error", new Error("spawn failed"));
    w.helpers[1]?.emit("exit", 1);
    await w.end(1);
    expect(w.lines).toEqual([KEEPING, could("caffeinate exited with code 1")]);
    void w.go();
    await w.end(2);
    void w.go();
    expect(w.started).toHaveLength(4);
    expect(w.lines.slice(2)).toEqual(["kept the computer awake during the last runs", KEEPING]);
  });

  test("a missing tool is logged once and the runs carry on", async () => {
    const w = world("linux", true);
    expect(w.go()).toBeInstanceOf(Promise);
    await w.end(0);
    void w.go();
    expect(w.started).toHaveLength(2);
    expect(w.lines).toEqual([could("systemd-inhibit: command not found")]);
  });

  test("a platform with no tool says so", () => {
    const w = world("freebsd");
    void w.go();
    expect(w.started).toHaveLength(0);
    expect(w.lines).toEqual([could("no tool for freebsd")]);
  });

  test("a run is covered while handleRun prepares it", async () => {
    const lines: string[] = [];
    const helper = new FakeHelper();
    const run = keepingAwake(handleRun, (line) => lines.push(line), {
      platform: "linux",
      start: () => helper as unknown as ChildProcess,
    });
    let during: string[] | undefined;
    const deps = {
      config: { org: "acme", host: { root: "/r", harnesses: {}, runs: { h: ["h"] } } },
      login: "ada",
      log: () => {},
      report: () => {},
      // Preparation looks for the checkout: the helper is already up, and no harness has started.
      exists: () => ((during = [...lines]), false),
    } as unknown as RunDeps;
    const message = { id: "r1", by: "ada", harness: "h", task: "acme/app#1", role: { kind: "writer" } };
    const status = await run(message as unknown as RunMessage, deps);
    expect(during).toEqual([KEEPING]);
    expect(status).toMatchObject({ state: "ended", failed: true });
    await tick();
    expect(helper.killed).toBe(true);
  });
});
