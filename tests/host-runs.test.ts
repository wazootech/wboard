import { describe, expect, test } from "bun:test";
import { hostAdapter, type HostLink } from "@/backend/host-adapter.ts";
import { parseConfig } from "@/config/parse.ts";
import { readOutput, stderrTail, STDERR_MAX } from "@/host/headless.ts";
import { handleRun, type RunDeps } from "@/host/run.ts";
import { parseStatus, type RunMessage } from "@/presence/run-wire.ts";
import { RunnerRegistry } from "@/presence/runners.ts";
import type { HubSocket, SocketTag } from "@/worker/hub.ts";
import { HOST_SILENT_MS, HostRuns } from "@/worker/host-runs.ts";
import { handleHostRuns, HOST_RUNS_PATH, hostSocketMessage } from "@/worker/host-runs-route.ts";
import { claudeJson, hostWorld, RUNS } from "./fixtures/host-world.ts";
import { memoryKv } from "./fixtures/memory-kv.ts";

const socketOf = (login: string, machine: string, sent: string[] = []): HubSocket => {
  const tag: SocketTag = { kind: "runner", login, runner: { id: "r", login, machine, harnesses: ["claude-code"] } };
  return { send: (text) => void sent.push(text), close: () => {}, tag: () => tag, retag: () => {} };
};
const status = (id: string, extra: Record<string, unknown> = {}) => JSON.stringify({ type: "status", id, ...extra });
const run: RunMessage = {
  type: "run",
  id: "hr_1",
  task: "acme/app#7",
  harness: "claude-code",
  role: { kind: "writer" },
  model: "claude-sonnet-5-5",
  budgetCents: 500,
  by: "ada",
};

describe("the org keeps host run statuses (#256)", () => {
  test("only the login and machine a run was sent to can report on it, and an ended run stays ended", () => {
    const runs = new HostRuns(memoryKv());
    runs.sent(run, "box");
    expect(hostSocketMessage(socketOf("eve", "box"), status("hr_1", { state: "ended" }), () => runs)).toBe(true);
    expect(hostSocketMessage(socketOf("ada", "other"), status("hr_1", { state: "ended" }), () => runs)).toBe(true);
    expect(runs.read("hr_1", true)?.status).toEqual({ state: "starting" });
    hostSocketMessage(socketOf("ada", "box"), status("hr_1", { state: "ended", reason: "end_turn" }), () => runs);
    hostSocketMessage(socketOf("ada", "box"), status("hr_1", { state: "running" }), () => runs);
    expect(runs.read("hr_1", true)?.status).toEqual({ state: "ended", reason: "end_turn" });
    expect(hostSocketMessage(socketOf("ada", "box"), '{"machine":"box"}', () => runs)).toBe(false);
  });

  test("a run unheard for 30 minutes with its host gone ends failed; a connected host keeps it", () => {
    const now = { at: 0 };
    const runs = new HostRuns(memoryKv(), () => now.at);
    runs.sent(run, "box");
    now.at = HOST_SILENT_MS + 1;
    expect(runs.read("hr_1", true)?.status.state).toBe("starting");
    expect(runs.read("hr_1", false)?.status).toMatchObject({ state: "ended", failed: true });
  });

  test("the routes send only to that login's connected host, and read and stop by run ID", async () => {
    const runs = new HostRuns(memoryKv());
    const sent: string[] = [];
    const deps = { sockets: () => [socketOf("ada", "box", sent)], runs };
    const call = (path: string, method = "GET", body?: unknown) =>
      handleHostRuns(new Request(`https://p${HOST_RUNS_PATH}${path}`, { method, body: JSON.stringify(body) }), deps);
    expect((await call("send", "POST", { login: "eve", machine: "box", run })).status).toBe(400);
    expect((await call("send", "POST", { login: "ada", machine: "gone", run })).status).toBe(409);
    expect((await call("send", "POST", { login: "ada", machine: "box", run })).status).toBe(202);
    expect(JSON.parse(sent[0] ?? "")).toEqual(run);
    expect(await (await call("hr_1")).json()).toEqual({ status: { state: "starting" } });
    expect((await call("hr_9")).status).toBe(404);
    expect((await call("hr_1/stop", "POST")).status).toBe(204);
    expect(JSON.parse(sent[1] ?? "")).toEqual({ type: "stop", id: "hr_1" });
  });
});

test("a run placed on alice's laptop never goes to bob's machine of the same name", async () => {
  const runs = new HostRuns(memoryKv());
  const [alice, bob]: string[][] = [[], []];
  const sockets = [socketOf("bob", "laptop", bob), socketOf("alice", "laptop", alice)];
  const request = new Request(`https://p${HOST_RUNS_PATH}send`, {
    method: "POST",
    body: JSON.stringify({ login: "alice", machine: "laptop", run: { ...run, by: "alice" } }),
  });
  expect((await handleHostRuns(request, { sockets: () => sockets, runs })).status).toBe(202);
  expect(bob).toEqual([]);
  expect(alice).toHaveLength(1);
  expect(hostSocketMessage(sockets[0]!, status("hr_1", { state: "ended" }), () => runs)).toBe(true);
  expect(runs.read("hr_1", true)?.status.state).toBe("starting");
});

describe("parseStatus", () => {
  test("reads a report as a last line, drops unknown verdicts, caps text, and zeroes cost", () => {
    expect(parseStatus(status("a", { state: "ended", report: { kind: "done", detail: "not a link" } }))).toEqual({
      type: "status",
      id: "a",
      state: "ended",
    });
    const counts = { inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4, activeSeconds: 5 };
    const parsed = parseStatus(
      status("a", {
        state: "ended",
        review: { verdict: "ship-it" },
        usage: { ...counts, cents: 999 },
        reason: "x".repeat(500),
      }),
    );
    expect(parsed).toEqual({
      type: "status",
      id: "a",
      state: "ended",
      reason: "x".repeat(200),
      usage: { ...counts, cents: 0 },
    });
    expect(parseStatus(status("a", { state: "exploded" }))).toBeUndefined();
    expect(
      parseStatus(status("a", { state: "ended", review: { verdict: "iterate", summary: "fix x" } }))?.review,
    ).toEqual({
      verdict: "iterate",
      summary: "fix x",
    });
  });
});

describe("readOutput", () => {
  test("reads Claude Code's JSON: the final message, counts, and a list price that is never billed", () => {
    expect(readOutput(claudeJson("WBOARD: DONE x"))).toEqual({
      text: "WBOARD: DONE x",
      usage: {
        inputTokens: 100,
        outputTokens: 20,
        cacheReadTokens: 5,
        cacheWriteTokens: 3,
        activeSeconds: 4,
        cents: 0,
      },
      listCents: 42,
    });
    const list = JSON.stringify([{ type: "system" }, { type: "result", result: "hi", is_error: true }]);
    expect(readOutput(list)).toMatchObject({ text: "hi", failed: true });
  });

  test("treats any other output as the final message", () => {
    expect(readOutput("plain text\nWBOARD: DONE x")).toEqual({ text: "plain text\nWBOARD: DONE x" });
    expect(readOutput('{"type":"other"}')).toEqual({ text: '{"type":"other"}' });
  });
});

describe("host.runs in wboard.yml", () => {
  const document = { org: "acme", sources: [{ search: "x" }] };
  const harnesses = { "claude-code": ["claude", "{prompt}"] };
  test("parses headless commands per harness", () => {
    expect(parseConfig({ ...document, host: { root: "/w", harnesses, runs: RUNS } }).host?.runs).toEqual(RUNS);
    expect(parseConfig({ ...document, host: { root: "/w", harnesses } }).host?.runs).toBeUndefined();
  });
  test("names what is wrong", () => {
    expect(() => parseConfig({ ...document, host: { root: "/w", harnesses, runs: [] } })).toThrow(
      "host.runs: must map",
    );
    expect(() => parseConfig({ ...document, host: { root: "/w", harnesses, runs: { "Bad!": ["x"] } } })).toThrow(
      'host.runs: "Bad!" is not a harness name',
    );
    expect(() => parseConfig({ ...document, host: { root: "/w", harnesses, runs: { claude: "claude -p" } } })).toThrow(
      "host.runs.claude: must be a list",
    );
  });
});

describe("handleRun refuses what it cannot run", () => {
  const config = parseConfig({
    org: "acme",
    sources: [{ search: "x" }],
    host: { root: "/w", harnesses: { "claude-code": ["claude", "{prompt}"] } },
  });
  const deps = { config, login: "ada", log: () => {} } as unknown as RunDeps;
  test("a harness with no host.runs command, and a run for someone else", async () => {
    expect(await handleRun(run, deps)).toMatchObject({
      state: "ended",
      failed: true,
      reason: "this host has no headless command for claude-code; add host.runs.claude-code to wboard.yml",
    });
    expect(await handleRun({ ...run, by: "eve" }, deps)).toMatchObject({
      failed: true,
      reason: expect.stringContaining("ada"),
    });
  });
});

test("a failed host run logs its last stderr lines locally and sends none to the server", async () => {
  const secret = "local-only-secret-line-433";
  const logs: string[] = [];
  const world = hostWorld(
    () => "",
    {},
    RUNS,
    () => ({
      process: () => ({
        done: Promise.resolve({ code: 143, stdout: "", stderr: secret, signal: "SIGTERM" }),
        kill: () => {},
      }),
      log: (line: string) => void logs.push(line),
    }),
  );
  world.runs.sent(run, "box");
  world.deliver(run);
  await world.settle();
  expect(logs.join("\n")).toContain(secret);
  expect(logs.join("\n")).toContain("exit code 143, signal SIGTERM");
  expect(world.toServer.join("\n")).not.toContain(secret);
  expect(world.toServer.join("\n")).toContain("exit code 143");

  const bounded = stderrTail(["first", "x".repeat(STDERR_MAX + 10), secret].join("\n"));
  expect(bounded).toContain(secret);
  expect(bounded.length).toBeLessThanOrEqual(STDERR_MAX);
});

test("a host run that ended blocked reads as failed, so its record ends", async () => {
  const link: HostLink = {
    send: async () => {},
    stop: async () => {},
    read: async () => ({ status: { state: "ended", report: { kind: "blocked", detail: "need a key" } } }),
  };
  expect(await hostAdapter(link).status("hr_1")).toEqual({
    state: "ended",
    failed: true,
    reason: "blocked: need a key",
  });
  expect(await hostAdapter(link).usage?.("hr_1")).toMatchObject({ cents: 0 });
});

test("a host announces the harnesses it runs headless", () => {
  const registry = new RunnerRegistry();
  registry.add("ada", { machine: "box", harnesses: ["claude-code"], runs: ["claude-code", "bad name!"] }, () => {});
  registry.add("ada", { machine: "old", harnesses: ["codex"] }, () => {});
  expect(registry.list("ada").map((info) => info.runs)).toEqual([["claude-code"], undefined]);
});
