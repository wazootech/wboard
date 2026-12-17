import { describe, expect, test } from "bun:test";
import { aliasNotices, handleStart, type StartDeps } from "@/commands/host.ts";
import { parseConfig } from "@/config/parse.ts";
import { startPresenceServer } from "@/presence/bun-server.ts";
import { createPresenceClient, type PresenceClient } from "@/presence/client.ts";
import { RunnerRegistry, type StartMessage } from "@/presence/runners.ts";
import type { PresenceInput, PresenceRecord } from "@/presence/types.ts";
import { connectHost, parseRegistered, parseStart } from "@/host/connect.ts";
import { childEnv, ensureWorktree } from "@/host/launch.ts";
import { planLaunch, PlanError } from "@/host/plan.ts";
import { allowed, handleAction } from "@/web/actions.ts";

const hostConfig = { root: "/w", harnesses: { "claude-code": ["wt", "-d", "{cwd}", "claude", "{prompt}"] } };
const config = parseConfig({ org: "Acme", sources: [{ search: "x" }], server: "http://p", host: hostConfig });
const exists = (path: string) => path.replaceAll("\\", "/") === "/w/repos/app/.git";

describe("the host config section", () => {
  const document = { org: "Acme", sources: [{ search: "x" }], server: "http://p" };

  test("host: and the old runner: alias load the same", () => {
    const viaHost = parseConfig({ ...document, host: hostConfig });
    const viaAlias = parseConfig({ ...document, runner: hostConfig });
    expect(viaAlias.host).toEqual(viaHost.host);
    expect(viaHost.hostFromAlias).toBeUndefined();
    expect(viaAlias.hostFromAlias).toBe(true);
  });

  test("a bad old section fails loudly and names the key written; with both keys, host: wins", () => {
    const both = parseConfig({ ...document, host: hostConfig, runner: { harnesses: {} } });
    expect(both.host).toEqual(parseConfig({ ...document, host: hostConfig }).host);
    expect(both.hostFromAlias).toBe(true);
    expect(() => parseConfig({ ...document, runner: { harnesses: {} } })).toThrow("runner.root");
    expect(() => parseConfig({ ...document, host: { harnesses: {} } })).toThrow("host.root");
  });

  test("alias use is logged for the command and for the config key", () => {
    expect(aliasNotices(false, false)).toEqual([]);
    expect(aliasNotices(true, false)).toHaveLength(1);
    expect(aliasNotices(true, true).join("\n")).toMatch(/wboard runner[\s\S]*runner:/);
  });
});

describe("RunnerRegistry", () => {
  test("lists and starts only your own hosts", () => {
    const registry = new RunnerRegistry();
    const sent: string[] = [];
    const id = registry.add("ada", { machine: "box", harnesses: ["codex"] }, (text) => sent.push(text)) ?? "";
    expect(registry.add("ada", { machine: "bad name!", harnesses: [] }, () => {})).toBeUndefined();
    expect(registry.list("bob")).toEqual([]);
    expect(registry.start("bob", { runner: id, task: "acme/app#1", harness: "codex" })).toMatchObject({ status: 403 });
    expect(registry.start("ada", { runner: id, task: "acme/app#1", harness: "claude" })).toMatchObject({ status: 400 });
    expect(registry.start("ada", { runner: id, task: "nope", harness: "codex" })).toMatchObject({ status: 400 });
    expect(registry.start("ada", { runner: id, task: "Acme/App#1", harness: "codex" })).toEqual({ ok: true });
    expect(JSON.parse(sent[0] ?? "")).toEqual({ type: "start", task: "acme/app#1", harness: "codex", by: "ada" });
  });
});

describe("planLaunch", () => {
  const plan = (task: string, harness = "claude-code") =>
    planLaunch({ org: config.org, host: hostConfig, machine: "box" }, { task, harness }, exists, 0);
  test("fills the command and environment", () => {
    const launch = plan("acme/app#12");
    expect(launch.branch).toBe("wboard-12");
    expect(launch.argv.slice(0, 4)).toEqual(["wt", "-d", launch.worktree, "claude"]);
    expect(launch.argv[4]).toContain("acme/app#12");
    expect(launch.argv[4]).not.toContain(";");
    expect(launch.env).toMatchObject({
      WBOARD_TASK: "acme/app#12",
      WBOARD_AGENT: "claude",
      WBOARD_HARNESS: "claude-code",
    });
  });
  test.each([
    ["other/app#1", "claude-code", "outside"],
    ["acme/missing#1", "claude-code", "no checkout"],
    ["acme/app#1", "codex", "no command"],
    ["acme/app#1;x", "claude-code", "not a task"],
  ])("refuses %s with %s", (task, harness, message) => {
    expect(() => plan(task, harness)).toThrow(PlanError);
    expect(() => plan(task, harness)).toThrow(message);
  });
});

test("ensureWorktree reuses an existing branch when a fresh one fails", () => {
  const runs: string[][] = [];
  const launch = planLaunch(
    { org: "acme", host: hostConfig, machine: "m" },
    { task: "acme/app#3", harness: "claude-code" },
    exists,
    0,
  );
  ensureWorktree(
    launch,
    (argv) => (runs.push(argv), { code: runs.length === 1 ? 128 : 0, stderr: "" }),
    () => false,
  );
  expect(runs.map((argv) => argv.at(-1))).toEqual(["wboard-3", "wboard-3"]);
  expect(runs[0]).toContain("-b");
  expect(runs[1]).not.toContain("-b");
});

describe("handleStart", () => {
  const setup = () => {
    const puts: PresenceInput[] = [];
    const spawned: { argv: string[]; env: Record<string, string> }[] = [];
    const presence = { put: async (input: PresenceInput) => (puts.push(input), input as PresenceRecord) };
    const deps: StartDeps = {
      config,
      machine: "box",
      login: "ada",
      presence: presence as unknown as PresenceClient,
      exec: () => ({ code: 0, stderr: "" }),
      spawn: (argv, _cwd, env) => void spawned.push({ argv, env }),
      exists,
      assign: async () => undefined,
      log: () => {},
    };
    return { deps, puts, spawned };
  };
  const message: StartMessage = { type: "start", task: "acme/app#5", harness: "claude-code", by: "ada" };
  test("claims, then launches with the session the claim used", async () => {
    const { deps, puts, spawned } = setup();
    expect(await handleStart(message, deps)).toContain("started claude-code on acme/app#5");
    expect(puts[0]?.session).toBe(spawned[0]?.env.WBOARD_SESSION ?? "missing");
  });
  test("refuses a start from another login", async () => {
    const { deps, spawned } = setup();
    expect(await handleStart({ ...message, by: "eve" }, deps)).toContain("refused");
    expect(spawned).toHaveLength(0);
  });
});

describe("web actions", () => {
  const actions = { token: "tok", runners: async () => [], start: async () => {}, message: async () => {} };
  const post = (headers: Record<string, string>) =>
    new Request("http://127.0.0.1:4800/api/start", {
      method: "POST",
      headers,
      body: '{"runner":"r1","task":"a/b#1","harness":"x"}',
    });
  const good = { origin: "http://127.0.0.1:4800", "content-type": "application/json", "x-wboard-token": "tok" };
  test("needs same origin, JSON, and the token", async () => {
    expect(allowed(post(good), "tok")).toBe(true);
    expect(allowed(post({ ...good, origin: "http://evil.example" }), "tok")).toBe(false);
    expect(allowed(post({ ...good, "x-wboard-token": "no" }), "tok")).toBe(false);
    expect(allowed(post({ ...good, "content-type": "text/plain" }), "tok")).toBe(false);
    expect((await handleAction(post(good), actions))?.status).toBe(202);
    expect((await handleAction(post({ ...good, origin: "null" }), actions))?.status).toBe(403);
  });
});

test("a start pressed on the server reaches the host over its WebSocket", async () => {
  const verify = async (token: string) => ({ "t-ada": "ada" })[token];
  const server = startPresenceServer({ org: "acme", hostname: "127.0.0.1", port: 0, verify });
  const got = Promise.withResolvers<StartMessage>();
  const registered = Promise.withResolvers<string>();
  const stop = connectHost(
    server.url,
    "t-ada",
    { machine: "box", harnesses: ["codex"] },
    {
      onRegistered: registered.resolve,
      onStart: got.resolve,
      onClosed: () => {},
    },
  );
  const id = await registered.promise;
  const ada = createPresenceClient(server.url, "t-ada");
  expect(await ada.runners()).toEqual([{ id, login: "ada", machine: "box", harnesses: ["codex"] }]);
  await ada.start({ runner: id, task: "acme/app#2", harness: "codex" });
  expect(await got.promise).toEqual({ type: "start", task: "acme/app#2", harness: "codex", by: "ada" });
  stop();
  server.stop();
});

test("the host ignores messages it cannot read", () => {
  expect(parseRegistered("not json")).toBeUndefined();
  expect(parseRegistered('{"type":"registered","id":3}')).toBeUndefined();
  expect(parseRegistered('{"type":"registered","id":"r1"}')).toBe("r1");
  expect(parseStart("{")).toBeUndefined();
  expect(parseStart('{"type":"start","task":1,"harness":"x"}')).toBeUndefined();
});

describe("childEnv", () => {
  test("drops the host's own session link and keeps the rest", () => {
    const env = childEnv(
      { PATH: "/bin", CLAUDE_CODE_BRIDGE_SESSION_ID: "session_parent", UNSET: undefined },
      { WBOARD_TASK: "acme/app#1" },
    );
    expect(env).toEqual({ PATH: "/bin", WBOARD_TASK: "acme/app#1" });
  });
});
