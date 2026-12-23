import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { agentFor, clientAgent, hookAgent, SESSION_ENV } from "@/agent/registry.ts";
import { attach, attachedHarness, attachNames, harnessesPath } from "@/commands/attach.ts";
import { type HookPayload, runHook } from "@/commands/hook.ts";
import { planLaunch } from "@/host/plan.ts";
import { hostStart } from "@/hosted/host-start.ts";
import type { PresenceClient } from "@/presence/client.ts";
import type { PresenceInput } from "@/presence/types.ts";
import { hostWorld, TASK } from "./fixtures/host-world.ts";

const NAMES = ["TASK", "SESSION", "HARNESS", "AGENT"].map((name) => `WBOARD_${name}`);
const clear = () => [...NAMES, "CLAUDE_CODE_BRIDGE_SESSION_ID"].forEach((name) => delete process.env[name]);
let before: NodeJS.ProcessEnv;
beforeEach(() => {
  before = { ...process.env };
  clear();
});
afterEach(() => {
  clear();
  Object.assign(process.env, before);
});

/** hooked runs one hook event for an attached session and returns what it put on the board. */
async function hooked(payload: HookPayload, dir?: string): Promise<PresenceInput | undefined> {
  const puts: PresenceInput[] = [];
  const client = { put: async (input: PresenceInput) => (puts.push(input), input) } as unknown as PresenceClient;
  const named = dir ? (id: string) => attachedHarness(id, harnessesPath(dir)) : () => undefined;
  await runHook(payload, { presence: () => client, now: () => 0, attached: () => "acme/app#9", named });
  return puts[0];
}

test("each program's client name, hooks and session variables are its adapter's", () => {
  expect(clientAgent("Claude-Code")?.id).toBe("claude-code");
  expect(clientAgent("codex-mcp-client")?.id).toBe("codex");
  expect(clientAgent("other")).toBeUndefined();
  expect(hookAgent({ type: "agent-turn-complete" }).id).toBe("codex");
  expect(hookAgent({ hook_event_name: "Stop" }).id).toBe("claude-code");
  expect(SESSION_ENV).toEqual(["CLAUDE_CODE_BRIDGE_SESSION_ID"]);
});

test("the board names who acts after the harness's adapter", () => {
  expect(["claude-code", "codex", "other"].map((name) => agentFor(name).agent)).toEqual(["claude", "codex", "other"]);
});

test("an attached session is claimed as the agent its hooks report", async () => {
  expect(attachNames({}, {})).toEqual({ harness: "claude-code", agent: "claude" });
  expect(attachNames({ harness: "codex" }, {}).agent).toBe("codex");
  expect(attachNames({}, { WBOARD_HARNESS: "codex" }).agent).toBe("codex");
  expect(attachNames({}, { WBOARD_HARNESS: "wrapper" }).agent).toBe("wrapper");
  expect(attachNames({ agent: "me" }, { WBOARD_AGENT: "other" }).agent).toBe("me");
  process.env.WBOARD_HARNESS = "wrapper";
  const put = await hooked({ hook_event_name: "SessionStart", session_id: "s1" });
  expect(put).toMatchObject({ harness: "wrapper", agent: "wrapper" });
});

test("a Claude Code hook carries its session's link, and a Codex hook none", async () => {
  const link = "https://claude.ai/code/session_01TestAaaaaaaaaaaaaaaaaaa";
  process.env.CLAUDE_CODE_BRIDGE_SESSION_ID = "session_01TestAaaaaaaaaaaaaaaaaaa";
  expect((await hooked({ hook_event_name: "SessionStart", session_id: "s1" }))?.url).toBe(link);
  expect((await hooked({ hook_event_name: "SessionStart", session_id: "s1", turn_id: "t" }))?.url).toBeUndefined();
});

test("a headless run's lease is held by the agent of its harness", async () => {
  for (const [harness, agent] of [
    ["claude-code", "claude"],
    ["codex", "codex"],
  ] as const) {
    const world = hostWorld(() => "WBOARD: BLOCKED x");
    await hostStart(world.starts, { login: "ada", machine: "box", harness }, TASK).catch(() => {});
    await world.settle();
    expect(world.leases[0]).toMatchObject({ harness, agent });
  }
});

test("attach claims under the harness it was given, and that session's hooks say the same", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wboard-names-"));
  const puts: PresenceInput[] = [];
  const client = { put: async (input: PresenceInput) => (puts.push(input), input) } as unknown as PresenceClient;
  const presence = () => ({ client, server: "http://p", token: "t" });
  const flags = { session: "s1", assign: false, clear: false };
  const start = { hook_event_name: "SessionStart", session_id: "s1" };
  await attach("acme/app#9", { ...flags, harness: "wrapper" }, { presence, dir });
  expect(puts[0]).toMatchObject({ harness: "wrapper", agent: "wrapper" });
  expect(await hooked(start, dir)).toMatchObject({ harness: "wrapper", agent: "wrapper" });
  await attach("acme/app#9", flags, { presence, dir });
  expect(puts[1]).toMatchObject({ harness: "claude-code", agent: "claude" });
  expect(await hooked({ ...start, turn_id: "t" }, dir)).toMatchObject({ harness: "codex", agent: "codex" });
});

test("a session the host opens is told the agent of its harness", () => {
  const harnesses = { codex: ["codex"], wrapper: ["wrapper"] };
  const config = { org: "acme", machine: "box", host: { root: "/w", harnesses } };
  for (const harness of ["codex", "wrapper"])
    expect(planLaunch(config, { task: "acme/app#1", harness }, () => true, 0).env.WBOARD_AGENT).toBe(harness);
});
