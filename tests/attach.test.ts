import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { attachedTask, hookSession, readSessions, writeSession } from "@/commands/attach.ts";
import { runHook } from "@/commands/hook.ts";
import type { PresenceClient } from "@/presence/client.ts";
import type { PresenceInput, PresenceRecord } from "@/presence/types.ts";

const tempFile = () => join(mkdtempSync(join(tmpdir(), "wboard-attach-")), "nested", "sessions.json");

/** fakePresence records puts and releases. */
function fakePresence() {
  const puts: PresenceInput[] = [];
  const releases: string[] = [];
  const client: PresenceClient = {
    list: async () => [],
    put: async (input) => (puts.push(input), { ...input, login: "ada" } as PresenceRecord),
    release: async (id) => void releases.push(id),
    watch: () => () => {},
    whoami: async () => ({ login: "ada" }),
    runners: async () => [],
    start: async () => {},
  };
  return { client, puts, releases };
}

describe("sessions file", () => {
  test("attaches, reads back, and forgets a session", () => {
    const file = tempFile();
    expect(attachedTask("s1", file)).toBeUndefined();
    writeSession("s1", "acme/app#9", file);
    writeSession("s2", "acme/app#10", file);
    expect(attachedTask("s1", file)).toBe("acme/app#9");
    writeSession("s1", undefined, file);
    expect(readSessions(file)).toEqual({ s2: "acme/app#10" });
  });
  test("treats a broken file as empty and skips non-string entries", () => {
    const file = tempFile();
    writeSession("s1", "acme/app#9", file);
    writeFileSync(file, "not json");
    expect(readSessions(file)).toEqual({});
    writeFileSync(file, JSON.stringify({ a: "acme/app#1", b: 2 }));
    expect(readSessions(file)).toEqual({ a: "acme/app#1" });
  });
});

describe("hook with an attached session", () => {
  afterEach(() => {
    delete process.env.WBOARD_TASK;
    delete process.env.WBOARD_SESSION;
  });
  const sessions: Record<string, string> = { "abc-123": "acme/app#9" };
  const attached = (id: string) => sessions[id];

  test("heartbeats the attached task under the session attach claimed with", async () => {
    const presence = fakePresence();
    const deps = { presence: () => presence.client, now: () => 0, attached };
    const id = `abc-123`;
    expect(await runHook({ hook_event_name: "SessionStart", session_id: id }, deps)).toBe("start");
    expect(presence.puts[0]).toMatchObject({ task: "acme/app#9", session: hookSession(id), harness: "claude-code" });
    expect(await runHook({ hook_event_name: "SessionEnd", session_id: id }, deps)).toBe("end");
    expect(presence.releases).toEqual(["acme/app#9"]);
  });
  test("does nothing for a session that is not attached", async () => {
    const presence = fakePresence();
    const deps = { presence: () => presence.client, now: () => 0, attached };
    expect(await runHook({ hook_event_name: "SessionStart", session_id: "other" }, deps)).toBe("none");
    expect(presence.puts).toEqual([]);
  });
  test("WBOARD_TASK wins over an attached session", async () => {
    const presence = fakePresence();
    process.env.WBOARD_TASK = "acme/app#1";
    const deps = { presence: () => presence.client, now: () => 0, attached };
    expect(await runHook({ hook_event_name: "SessionStart", session_id: "abc-123" }, deps)).toBe("start");
    expect(presence.puts[0]?.task).toBe("acme/app#1");
  });
});
