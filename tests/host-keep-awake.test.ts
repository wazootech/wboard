import { describe, expect, test } from "bun:test";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { StartOptions } from "@/core/proc/spawn.ts";
import type { RunResult } from "@/host/headless.ts";
import { awakeCommand, keepingAwake } from "@/host/keep-awake.ts";

class FakeHelper extends EventEmitter {
  stdin = new PassThrough();
  killed = false;
  kill = () => (this.killed = true);
}

/** world wraps a fake run process; each run ends when its `end` is called. */
function world(platform: NodeJS.Platform = "linux", missing = false) {
  const helpers: FakeHelper[] = [];
  const started: { argv: string[]; options: StartOptions }[] = [];
  const lines: string[] = [];
  const ends: (() => void)[] = [];
  const run = keepingAwake(
    () => {
      const done = new Promise<RunResult>((resolve) => ends.push(() => resolve({ code: 0, stdout: "", stderr: "" })));
      return { done, kill: () => {} };
    },
    (line) => lines.push(line),
    {
      platform,
      pid: 42,
      start: (argv, options) => {
        if (missing) throw new Error(`${argv[0]}: command not found`);
        started.push({ argv, options });
        const helper = new FakeHelper();
        helpers.push(helper);
        return helper as unknown as ChildProcess;
      },
    },
  );
  const go = () => run(["harness"], "/w", {});
  const end = async (index: number) => {
    ends[index]?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return { go, end, helpers, started, lines };
}

describe("keeping the computer awake (#432)", () => {
  test("one helper lives from the first run to the end of the last", async () => {
    const w = world();
    w.go();
    w.go();
    expect(w.started).toHaveLength(1);
    await w.end(0);
    expect(w.helpers[0]?.killed).toBe(false);
    await w.end(1);
    expect(w.helpers[0]?.killed).toBe(true);
    expect(w.helpers[0]?.stdin.writableEnded).toBe(true);
    w.go();
    expect(w.started).toHaveLength(2);
    expect(w.lines).toEqual([
      "keeping the computer awake while runs are live",
      "no longer keeping the computer awake",
      "keeping the computer awake while runs are live",
    ]);
  });

  test("each helper ends itself when the host is gone", () => {
    expect(awakeCommand("darwin", 42)).toEqual(["caffeinate", "-i", "-w", "42"]);
    expect(awakeCommand("win32", 42)?.at(-1)).toEndWith("Wait-Process -Id 42");
    expect(awakeCommand("linux", 42)?.at(-1)).toBe("cat");
    const w = world("linux");
    w.go();
    expect(w.started[0]?.options.stdio).toEqual(["pipe", "ignore", "ignore"]);
  });

  test("a missing tool is logged once and the runs carry on", async () => {
    const w = world("linux", true);
    expect(w.go().done).toBeInstanceOf(Promise);
    await w.end(0);
    w.go();
    expect(w.lines).toEqual([
      "could not keep the computer awake (systemd-inhibit: command not found); it may sleep during runs",
    ]);
  });

  test("a helper that fails is logged once and not started again", async () => {
    const w = world("darwin");
    w.go();
    w.helpers[0]?.emit("error", new Error("spawn failed"));
    w.helpers[0]?.emit("exit", 1);
    await w.end(0);
    w.go();
    expect(w.started).toHaveLength(1);
    expect(w.lines.slice(1)).toEqual(["could not keep the computer awake (spawn failed); it may sleep during runs"]);
  });

  test("a platform with no tool says so", () => {
    const w = world("freebsd");
    w.go();
    expect(w.started).toHaveLength(0);
    expect(w.lines).toEqual(["could not keep the computer awake (no tool for freebsd); it may sleep during runs"]);
  });
});
