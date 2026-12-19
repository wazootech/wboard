import { expect, test } from "bun:test";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { spawnInherited } from "@/commands/run.ts";
import { exitCode, NOT_FOUND, ProgramNotFound, runSync, start, type StartOptions } from "@/core/proc/spawn.ts";
import { isAlias } from "@/core/proc/which.ts";
import { spawnDetached } from "@/host/launch.ts";

const node = process.execPath;

test("a missing program throws before starting, and runSync gives 127", () => {
  expect(() => start(["wboard-no-such-program"])).toThrow(ProgramNotFound);
  expect(runSync(["wboard-no-such-program"]).code).toBe(NOT_FOUND);
});

test("the exit code of a fake program comes through", async () => {
  const child = start([node, "-e", "process.exit(7)"], { stdio: "ignore" });
  expect(await exitCode(child)).toBe(7);
});

test("a program ended by a signal exits 128 plus the signal number", async () => {
  if (process.platform === "win32") return;
  const child = start([node, "-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  child.kill("SIGTERM");
  expect(await exitCode(child)).toBe(128 + 15);
});

test("a late 'error' event after a successful start does not give 127", async () => {
  const child = start([node, "-e", "setTimeout(() => process.exit(5), 200)"], { stdio: "ignore" });
  const code = exitCode(child);
  child.emit("error", new Error("EPERM"));
  expect(await code).toBe(5);
});

test("a program that cannot start gives 127", async () => {
  const child = start([node, "-e", "0"], { stdio: "ignore", cwd: "wboard-no-such-folder" });
  expect(await exitCode(child)).toBe(NOT_FOUND);
});

test("runSync keeps more than 1 MB of stderr and the exit code", () => {
  const ran = runSync([node, "-e", "process.stderr.write('x'.repeat(3_000_000))"]);
  expect(ran.code).toBe(0);
  expect(ran.stderr.length).toBe(3_000_000);
});

test("spawnDetached throws for a missing folder", () => {
  expect(() => spawnDetached([node, "-e", "0"], "wboard-no-such-folder", {})).toThrow();
});

test("an alias that cannot be stat-ed is found by lstat, but a directory is not", () => {
  const file = { isDirectory: () => false };
  const dir = { isDirectory: () => true };
  expect(isAlias("wt.exe", "win32", () => file)).toBe(true);
  expect(isAlias("wt.exe", "win32", () => dir)).toBe(false);
  expect(isAlias("wt.exe", "linux", () => file)).toBe(false);
  expect(
    isAlias("wt.exe", "win32", () => {
      throw new Error("ENOENT");
    }),
  ).toBe(false);
});

test("runSync reports a failing program's code and stderr", () => {
  const ran = runSync([node, "-e", "console.error('bad'); process.exit(3)"]);
  expect(ran).toEqual({ code: 3, stderr: "bad" });
});

test("spawnInherited leaves windowsHide off, so a windowed program shows its window", () => {
  let seen: StartOptions | undefined;
  const child = Object.assign(new EventEmitter(), { kill: () => true, pid: 1 }) as unknown as ChildProcess;
  spawnInherited(["x"], (_argv, options) => ((seen = options), child));
  expect(seen).toEqual({ stdio: "inherit", windowsHide: false });
});
