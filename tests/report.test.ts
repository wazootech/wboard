import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hookAction, runHook, throttled } from "@/commands/hook.ts";
import { suggestNext } from "@/core/next.ts";
import type { Task } from "@/core/task.ts";
import { McpHandler } from "@/mcp/protocol.ts";
import { createTools, identify } from "@/mcp/tools.ts";
import type { PresenceClient } from "@/presence/client.ts";
import type { PresenceInput, PresenceRecord } from "@/presence/types.ts";

const task = (id: string, over: Partial<Task> = {}): Task => ({
  id,
  kind: "issue",
  repo: "acme/app",
  number: 1,
  title: id,
  url: "",
  state: "open",
  assignees: [],
  labels: [],
  updatedAt: "2026-12-01",
  ...over,
});

/** fakePresence records every call. */
function fakePresence() {
  const calls: string[] = [];
  const puts: PresenceInput[] = [];
  const client: PresenceClient = {
    list: async () => [],
    put: async (input) => (
      puts.push(input),
      calls.push(`put ${input.task}`),
      { ...input, login: "ada" } as PresenceRecord
    ),
    release: async (id) => void calls.push(`release ${id}`),
    watch: () => () => {},
    whoami: async () => ({ login: "ada" }),
    runners: async () => [],
    start: async () => {},
  };
  return { client, calls, puts };
}

describe("suggestNext", () => {
  test("skips held, others' and in-PR tasks; puts yours first, then priority", () => {
    const tasks = [
      task("a#1", { priority: "P2" }),
      task("a#2", { priority: "P0" }),
      task("a#3", { assignees: ["bob"] }),
      task("a#4", { assignees: ["Ada"], priority: "P3" }),
      task("a#5", { pull: { number: 9, url: "", state: "open", draft: false } }),
      task("a#6", { kind: "pr" }),
      task("a#7", { priority: "P0" }),
    ];
    const ids = suggestNext(tasks, new Set(["a#7"]), "ada").map((item) => item.task.id);
    expect(ids).toEqual(["a#4", "a#2", "a#1"]);
  });
});

describe("MCP", () => {
  test("initializes, lists tools, and claims as the connecting harness", async () => {
    const presence = fakePresence();
    let handler: McpHandler | undefined;
    const tools = createTools({
      presence: () => presence.client,
      next: async () => [],
      client: () => handler?.client ?? {},
      session: "sess-1",
    });
    handler = new McpHandler(tools, "0.0.0");
    const init = await handler.handle({ id: 1, method: "initialize", params: { clientInfo: { name: "claude-code" } } });
    expect(init).toMatchObject({ result: { serverInfo: { name: "wboard" } } });
    expect(await handler.handle({ method: "notifications/initialized" })).toBeUndefined();
    const list = (await handler.handle({ id: 2, method: "tools/list" })) as { result: { tools: { name: string }[] } };
    expect(list.result.tools.map((tool) => tool.name)).toEqual([
      "wboard_next",
      "wboard_claim",
      "wboard_update",
      "wboard_release",
    ]);
    const args = { task: "Acme/App#3", note: "starting", payer: "org" };
    const call = await handler.handle({
      id: 3,
      method: "tools/call",
      params: { name: "wboard_claim", arguments: args },
    });
    expect(call).toMatchObject({ result: { content: [{ text: "claimed acme/app#3" }] } });
    expect(presence.puts[0]).toMatchObject({
      harness: "claude-code",
      agent: "claude",
      session: "sess-1",
      note: "starting",
      payer: "org",
    });
    const bad = await handler.handle({ id: 4, method: "tools/call", params: { name: "wboard_claim", arguments: {} } });
    expect(bad).toMatchObject({ result: { isError: true } });
    expect(await handler.handle({ id: 5, method: "nope" })).toMatchObject({ error: { code: -32601 } });
  });
  test("identify knows Codex and falls back to mcp", () => {
    expect(identify({ name: "codex-mcp-client" })).toEqual({ harness: "codex", agent: "codex" });
    expect(identify({ name: "other" })).toEqual({ harness: "mcp", agent: "agent" });
  });
});

describe("hook", () => {
  afterEach(() => {
    delete process.env.WBOARD_TASK;
    delete process.env.WBOARD_SESSION;
  });
  test("maps events", () => {
    expect(hookAction({ hook_event_name: "SessionStart" })).toBe("start");
    expect(hookAction({ hook_event_name: "PostToolUse" })).toBe("beat");
    expect(hookAction({ type: "agent-turn-complete" })).toBe("beat");
    expect(hookAction({ hook_event_name: "SessionEnd" })).toBe("end");
    expect(hookAction({ hook_event_name: "Notification" })).toBe("none");
  });
  test("throttles heartbeats per session", () => {
    const dir = mkdtempSync(join(tmpdir(), "wboard-test-"));
    expect(throttled("s", 0, dir)).toBe(false);
    expect(throttled("s", 10_000, dir)).toBe(true);
    expect(throttled("s", 31_000, dir)).toBe(false);
  });
  test("does nothing without WBOARD_TASK, and starts and ends with it", async () => {
    const presence = fakePresence();
    const deps = { presence: () => presence.client, now: () => 0 };
    expect(await runHook({ hook_event_name: "SessionStart" }, deps)).toBe("none");
    process.env.WBOARD_TASK = "acme/app#9";
    process.env.WBOARD_SESSION = `t-${Date.now()}`;
    expect(await runHook({ hook_event_name: "SessionStart", session_id: "x" }, deps)).toBe("start");
    expect(await runHook({ hook_event_name: "SessionEnd" }, deps)).toBe("end");
    expect(presence.calls).toEqual(["put acme/app#9", "release acme/app#9"]);
    expect(presence.puts[0]).toMatchObject({ harness: "claude-code", agent: "claude", activity: "coding" });
  });
});
