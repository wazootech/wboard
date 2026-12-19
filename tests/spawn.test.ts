import { expect, test } from "bun:test";
import { exitCode, NOT_FOUND, ProgramNotFound, runSync, start } from "@/core/proc/spawn.ts";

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

test("runSync reports a failing program's code and stderr", () => {
  const ran = runSync([node, "-e", "console.error('bad'); process.exit(3)"]);
  expect(ran).toEqual({ code: 3, stderr: "bad" });
});
