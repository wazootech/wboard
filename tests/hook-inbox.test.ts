import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_CHECK_MS, inboxOutput, type InboxDeps } from "@/commands/hook-inbox.ts";
import type { Waiting } from "@/presence/messages.ts";

const post = { hook_event_name: "PostToolUse", session_id: "s1", tool_name: "Bash" };
const stop = { hook_event_name: "Stop", session_id: "s1", stop_hook_active: false };

/** inbox is a fake wboard: `waiting` answers from `state`, or throws while `down`, and counts its calls. */
function inbox(start: Waiting = { count: 0, unseen: 0, newest: 0 }) {
  const fake = { state: start, down: false, calls: 0, now: 0 };
  const deps: InboxDeps = {
    waiting: async () => {
      fake.calls++;
      if (fake.down) throw new Error("connect ECONNREFUSED");
      return fake.state;
    },
    now: () => fake.now,
    dir: mkdtempSync(join(tmpdir(), "wboard-inbox-test-")),
  };
  return { fake, deps };
}

describe("the inbox hook", () => {
  test("says nothing when no message waits, and surfaces unread ones after a tool call", async () => {
    const { fake, deps } = inbox();
    expect(await inboxOutput(post, deps)).toBeUndefined();
    fake.state = { count: 2, unseen: 2, newest: 5 };
    fake.now += INBOX_CHECK_MS;
    const output = await inboxOutput(post, deps);
    expect(output?.hookSpecificOutput?.hookEventName).toBe("PostToolUse");
    expect(output?.hookSpecificOutput?.additionalContext).toStartWith("2 wboard messages waiting: call wboard_inbox");
    expect(output?.decision).toBeUndefined();
  });

  test("asks wboard at most once per 30 seconds, and tells each batch once", async () => {
    const { fake, deps } = inbox({ count: 1, unseen: 1, newest: 5 });
    expect(await inboxOutput(post, deps)).toBeDefined();
    expect(await inboxOutput(post, deps)).toBeUndefined();
    fake.now += INBOX_CHECK_MS - 1;
    expect(await inboxOutput(post, deps)).toBeUndefined();
    expect(fake.calls).toBe(1);
    fake.now += 1;
    expect(await inboxOutput(post, deps)).toBeUndefined();
    expect(fake.calls).toBe(2);
    fake.state = { count: 2, unseen: 2, newest: 9 };
    fake.now += INBOX_CHECK_MS;
    expect(await inboxOutput(post, deps)).toBeDefined();
  });

  test("stays quiet while wboard is down, and does not retry on every tool call", async () => {
    const { fake, deps } = inbox();
    fake.down = true;
    expect(await inboxOutput(post, deps)).toBeUndefined();
    expect(await inboxOutput(stop, deps)).toBeUndefined();
    expect(fake.calls).toBe(1);
  });

  test("Stop blocks once per batch, then lets the agent stop", async () => {
    const { fake, deps } = inbox({ count: 1, unseen: 1, newest: 5 });
    const blocked = await inboxOutput(stop, deps);
    expect(blocked?.decision).toBe("block");
    expect(blocked?.reason).toContain("call wboard_inbox");
    expect(await inboxOutput(stop, deps)).toBeUndefined();
    fake.now += INBOX_CHECK_MS;
    expect(await inboxOutput(stop, deps)).toBeUndefined();
    expect(await inboxOutput(post, deps)).toBeUndefined();
    fake.state = { count: 2, unseen: 1, newest: 8 };
    fake.now += INBOX_CHECK_MS;
    expect((await inboxOutput({ ...stop, stop_hook_active: true }, deps))?.decision).toBeUndefined();
    expect((await inboxOutput(stop, deps))?.decision).toBe("block");
  });

  test("acts only on Claude Code's PostToolUse and Stop", async () => {
    const { fake, deps } = inbox({ count: 1, unseen: 1, newest: 5 });
    expect(await inboxOutput({ ...post, hook_event_name: "SessionStart" }, deps)).toBeUndefined();
    expect(await inboxOutput({ ...post, turn_id: "codex-turn" }, deps)).toBeUndefined();
    expect(await inboxOutput({ hook_event_name: "Stop" }, deps)).toBeUndefined();
    expect(fake.calls).toBe(0);
  });
});
