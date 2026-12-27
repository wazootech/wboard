import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleStart, type StartDeps } from "@/commands/host.ts";
import { AGENT_LIVES } from "@/core/scm/host-failures.ts";
import { runProcess } from "@/host/headless.ts";
import { family, LiveAgents, type Proc } from "@/host/live-agents.ts";
import { handleRun, type RunDeps } from "@/host/run.ts";
import { alive } from "@/host/open-runs.ts";
import { type SeenFile, seenFile } from "@/host/seen.ts";
import { REASON_MAX, type RunMessage } from "@/presence/run-wire.ts";

const AGENT = join(import.meta.dir, "fixtures", "hanging-agent.ts");
const ROOT_DIR = join(import.meta.dir, "..");
const ROOT = join(tmpdir(), "code");
const FOLDER = join(ROOT, "worktrees", "app", "wboard-7");
const MINUTE = 60_000;

/** memory is a SeenFile that two hosts can share. */
function memory(): SeenFile {
  let saved: string[] = [];
  return { load: () => saved, save: (entries) => void (saved = entries) };
}
const probe = (found?: Proc[]) => () => found;
const proc = (pid: number, started: number, parent = 1): Proc => ({ pid, parent, started });

test("a restarted host refuses a folder while the agent left there runs, and takes it once it ended", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wboard-live-"));
  const path = join(dir, "live-agents.json");
  const agent = runProcess([process.execPath, AGENT], dir, {});
  try {
    new LiveAgents(seenFile(path)).add(FOLDER, "hr_1", agent.pid);
    const restarted = new LiveAgents(seenFile(path));
    expect(() => restarted.refuse(FOLDER)).toThrow(`process ${agent.pid}, the agent of hr_1, still runs`);
    expect(() => restarted.refuse(`${FOLDER}8`)).not.toThrow();
    agent.kill(true);
    await agent.done;
    expect(() => restarted.refuse(FOLDER)).not.toThrow();
    expect(seenFile(path).load()).toEqual([]);
  } finally {
    agent.kill(true);
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);

/** HOST starts an agent through a second program, records it, says its ID, and waits to be killed. */
const HOST = `
import { runProcess } from "@/host/headless.ts";
import { LiveAgents } from "@/host/live-agents.ts";
import { seenFile } from "@/host/seen.ts";
const [file, folder, ...argv] = process.argv.slice(2);
const agent = runProcess(argv, process.cwd(), {});
new LiveAgents(seenFile(file)).add(folder, "hr_1", agent.pid);
console.log(agent.pid);
setInterval(() => {}, 1000);
`;

test.skipIf(process.platform !== "win32")(
  "an agent that `cmd /c` left behind a killed host is found",
  async () => {
    // In the repository, so that `@/` resolves.
    const dir = mkdtempSync(join(import.meta.dir, "..", "node_modules", ".wboard-live-"));
    const path = join(dir, "live-agents.json");
    const script = join(dir, "host.ts");
    writeFileSync(script, HOST);
    const tsconfig = join(import.meta.dir, "..", "tsconfig.json");
    const argv = [process.execPath, `--tsconfig-override=${tsconfig}`, script, path, FOLDER];
    const host = Bun.spawn([...argv, "cmd", "/c", process.execPath, AGENT], { cwd: ROOT_DIR, stdout: "pipe" });
    let left: number | undefined;
    try {
      const { value } = await host.stdout.getReader().read();
      const shell = Number(new TextDecoder().decode(value));
      await Bun.sleep(1_000);
      host.kill(9);
      await host.exited;
      while (alive(shell)) await Bun.sleep(20);
      let said = "";
      try {
        new LiveAgents(seenFile(path)).refuse(FOLDER);
      } catch (error) {
        said = (error as Error).message;
      }
      expect(said).toContain("the agent of hr_1, still runs");
      left = Number(/process (\d+)/.exec(said)![1]);
      expect(left).not.toBe(shell);
      process.kill(left);
      while (alive(left)) await Bun.sleep(20);
      expect(() => new LiveAgents(seenFile(path)).refuse(FOLDER)).not.toThrow();
    } finally {
      host.kill(9);
      if (left !== undefined && alive(left)) process.kill(left);
      rmSync(dir, { recursive: true, force: true });
    }
  },
  40_000,
);

test("a process is the agent, or its child, only by when it started", () => {
  const at = 10 * MINUTE;
  const later = at + 2 * MINUTE;
  const refused = (found: Proc[]) => {
    const file = memory();
    new LiveAgents(file).add(FOLDER, "hr_1", 7, at);
    try {
      new LiveAgents(file, probe(found)).refuse(FOLDER);
    } catch (error) {
      return Number(/process (\d+)/.exec((error as Error).message)![1]);
    }
    expect(file.load()).toEqual([]);
    return undefined;
  };
  expect(refused([proc(7, at)])).toBe(7);
  expect(refused([proc(9, at, 7)])).toBe(9);
  expect(refused([])).toBeUndefined();
  // The ID was given to a later process, whose child is not the agent's either.
  expect(refused([proc(7, later), proc(9, later + 1, 7)])).toBeUndefined();
  expect(refused([proc(7, later), proc(9, at, 7)])).toBe(9);
  // An older child is of an earlier process with that ID.
  expect(refused([proc(9, at - 2 * MINUTE, 7)])).toBeUndefined();
});

test("not knowing whether the agent runs refuses, and keeps the record for the next Start", () => {
  const file = memory();
  const agents = new LiveAgents(file, probe());
  agents.add(FOLDER, "hr_1", 7);
  for (let i = 0; i < 2; i++) expect(() => agents.refuse(FOLDER)).toThrow("could not tell whether process 7");
  expect(file.load()).toHaveLength(1);
});

test("a folder is the same however it is spelled", () => {
  const file = memory();
  const agents = new LiveAgents(file, probe([proc(7, 0)]));
  agents.add(FOLDER, "hr_1", 7);
  expect(() => agents.refuse(join(FOLDER, "..", "wboard-7"))).toThrow();
  const upper = () => agents.refuse(FOLDER.toUpperCase());
  if (process.platform === "win32") expect(upper).toThrow();
  else expect(upper).not.toThrow();
});

test("the system says when a process started, and that a missing one is gone", () => {
  const self = family(process.pid)?.find((one) => one.pid === process.pid);
  // Near enough that a wrong time zone would show.
  expect(Math.abs(self!.started - (Date.now() - process.uptime() * 1000))).toBeLessThan(MINUTE);
  expect(family(999_999_999)).toEqual([]);
}, 30_000);

const message = (kind: string) =>
  ({ type: "run", id: "hr_2", task: "acme/app#7", harness: "claude-code", role: { kind }, by: "ada" }) as RunMessage;

/** hostDeps is a host whose folder holds the agent of an earlier run, and what it launched and did first. */
function hostDeps(agents: LiveAgents) {
  const did: string[] = [];
  const host = { root: ROOT, harnesses: { "claude-code": ["claude"] }, runs: { "claude-code": ["claude"] } };
  const deps = {
    config: { org: "acme", host },
    login: "ada",
    machine: "box",
    exists: () => true,
    exec: () => (did.push("exec"), { code: 0, stderr: "" }),
    assign: async () => void did.push("assign"),
    presence: { put: async () => void did.push("claim") },
    spawn: () => void did.push("spawn"),
    process: () => {
      did.push("launch");
      return { pid: 8, done: Promise.resolve({ code: 0, stdout: "", stderr: "" }), kill() {} };
    },
    running: new Map(),
    report: () => {},
    log: (line: string) => did.push(`log ${line}`),
    agents,
  };
  return { did, deps };
}
const file = memory();

test("neither kind of Start touches a folder where an agent still runs, and the board is told why", async () => {
  const agents = new LiveAgents(file, probe([proc(7, 0)]));
  agents.add(FOLDER, "hr_1", 7);
  const { did, deps } = hostDeps(agents);
  for (const kind of ["writer", "fixer"]) {
    const status = await handleRun(message(kind), deps as unknown as RunDeps);
    expect(status).toMatchObject({ failed: true, reason: AGENT_LIVES });
  }
  expect(AGENT_LIVES.length).toBeLessThanOrEqual(REASON_MAX);
  expect(did.every((line) => line.startsWith("log hr_2 failed: process 7"))).toBe(true);
  did.length = 0;
  const start = { type: "start", task: "acme/app#7", harness: "claude-code", by: "ada" } as const;
  expect(await handleStart(start as never, deps as unknown as StartDeps)).toContain("still runs in");
  expect(did).toEqual([]);
  agents.drop("hr_1");
});

test("a run records its agent while it works, and forgets it when it ends", async () => {
  const held: string[][] = [];
  const agents = new LiveAgents(file, probe([proc(7, 0)]));
  const { deps } = hostDeps(agents);
  let end = () => {};
  const done = new Promise((resolve) => (end = () => resolve({ code: 0, stdout: "", stderr: "" })));
  const process = () => ({ pid: 8, done, kill() {} });
  const report = () => void held.push(file.load());
  const run = handleRun(message("writer"), { ...deps, process, report } as unknown as RunDeps);
  while (held.length === 0) await Bun.sleep(1);
  end();
  await run;
  expect(held[0]).toHaveLength(1);
  expect(held[0]![0]).toStartWith("8:");
  expect(held[0]![0]).toEndWith(`:hr_2:${FOLDER}`);
  expect(file.load()).toEqual([]);
});
