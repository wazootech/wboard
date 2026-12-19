import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hookAction, hookSessionId, hookSource, runHook, type HookAction, type HookPayload } from "@/commands/hook.ts";
import type { PresenceClient } from "@/presence/client.ts";
import type { PresenceInput } from "@/presence/types.ts";
import { resolveShim, type ShimDeps } from "@/core/proc/shim.ts";

const fixtures = join(import.meta.dir, "fixtures");
const fixture = (name: string): HookPayload => JSON.parse(readFileSync(join(fixtures, name), "utf8")) as HookPayload;
const CODEX_SESSION = "0000aaaa-1111-2222-3333-444455556666";

/** fakePresence records puts and releases. */
function fakePresence() {
  const puts: PresenceInput[] = [];
  const released: string[] = [];
  const client: PresenceClient = {
    list: async () => [],
    put: async (input) => (puts.push(input), { ...input, login: "me", claimedAt: 0, seenAt: 0, expiresAt: 0 }),
    release: async (task) => void released.push(task),
    watch: () => () => {},
    whoami: async () => ({ login: "me" }),
    runners: async () => [],
    start: async () => {},
  };
  return { client, puts, released };
}

const ENV = ["WBOARD_TASK", "WBOARD_SESSION", "WBOARD_HARNESS", "WBOARD_AGENT"] as const;
let saved: Record<string, string | undefined> = {};
beforeEach(() => {
  saved = Object.fromEntries(ENV.map((name) => [name, process.env[name]]));
  for (const name of ENV) delete process.env[name];
  process.env.WBOARD_TASK = "acme/app#12";
});
afterEach(() => {
  for (const name of ENV) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
});

describe("Codex hook and notify payloads (codex-cli 0.162.1)", () => {
  const cases: [string, HookAction][] = [
    ["codex/session-start.json", "start"],
    ["codex/user-prompt-submit.json", "beat"],
    ["codex/post-tool-use.json", "beat"],
    ["codex/stop.json", "beat"],
    ["codex/session-end.json", "end"],
    ["codex/notify.json", "beat"],
    ["codex/notify-omitted.json", "beat"],
  ];
  test.each(cases)("%s is a %s from codex", (name, action) => {
    const payload = fixture(name);
    expect(hookAction(payload)).toBe(action);
    expect(hookSource(payload)).toBe("codex");
    expect(hookSessionId(payload)).toBe(CODEX_SESSION);
  });
  test("Claude Code payloads stay claude", () => {
    expect(hookSource(fixture("claude/session-start.json"))).toBe("claude");
    expect(hookSource(fixture("claude/post-tool-use.json"))).toBe("claude");
  });
  test("a Codex SessionStart holds the task as codex, under the Codex session id", async () => {
    const presence = fakePresence();
    const deps = { presence: () => presence.client, now: () => 0 };
    expect(await runHook(fixture("codex/session-start.json"), deps)).toBe("start");
    expect(presence.puts[0]).toMatchObject({ harness: "codex", agent: "codex", session: `hook-${CODEX_SESSION}` });
  });
  test("a notify and a UserPromptSubmit renew the claim, and SessionEnd releases it", async () => {
    const presence = fakePresence();
    let now = Date.now();
    const deps = { presence: () => presence.client, now: () => (now += 60_000) };
    process.env.WBOARD_SESSION = `codex-test-${Date.now()}`;
    expect(await runHook(fixture("codex/user-prompt-submit.json"), deps)).toBe("beat");
    expect(await runHook(fixture("codex/notify.json"), deps)).toBe("beat");
    expect(await runHook(fixture("codex/session-end.json"), deps)).toBe("end");
    expect(presence.puts.map((put) => put.harness)).toEqual(["codex", "codex"]);
    expect(presence.released).toEqual(["acme/app#12"]);
  });
});

describe("resolveShim", () => {
  const shim = readFileSync(join(fixtures, "codex/npm-shim.cmd"), "utf8");
  const deps = (over: Partial<ShimDeps> = {}): ShimDeps => ({
    platform: "win32",
    which: () => "C:\\npm\\codex.cmd",
    read: () => shim,
    exists: () => false,
    ...over,
  });
  test("runs an npm shim's script with node, keeping the arguments", () => {
    expect(resolveShim(["codex", "exec", "hi"], deps())).toEqual([
      "node",
      "C:\\npm\\node_modules\\@openai\\codex\\bin\\codex.js",
      "exec",
      "hi",
    ]);
  });
  test("uses the node.exe beside the shim when there is one", () => {
    expect(resolveShim(["codex"], deps({ exists: () => true }))[0]).toBe("C:\\npm\\node.exe");
  });
  test("leaves other commands alone", () => {
    expect(resolveShim(["codex"], deps({ platform: "linux" }))).toEqual(["codex"]);
    expect(resolveShim(["wt", "-d", "x"], deps({ which: () => "C:\\apps\\wt.exe" }))).toEqual(["wt", "-d", "x"]);
    expect(resolveShim(["x"], deps({ read: () => "@echo off\r\nother.exe %*" }))).toEqual(["x"]);
    expect(resolveShim(["x"], deps({ which: () => null }))).toEqual(["x"]);
  });
  test.skipIf(process.platform !== "win32")("passes cmd.exe special characters through on Windows", () => {
    const dir = mkdtempSync(join(tmpdir(), "wboard-shim-"));
    writeFileSync(join(dir, "echo.cmd"), shim.replace("node_modules\\@openai\\codex\\bin\\codex.js", "echo.js"));
    writeFileSync(join(dir, "echo.js"), "console.log(JSON.stringify(process.argv.slice(2)))");
    const args = ['say "hi"', "100% & more", "^caret"];
    expect(() => Bun.spawnSync([join(dir, "echo.cmd"), ...args])).toThrow();
    const [node, ...rest] = resolveShim([join(dir, "echo.cmd"), ...args]);
    expect(node).toBe("node");
    // Run the script with Bun itself: a version manager's node shim (Volta) can mangle `^` on its own.
    const out = Bun.spawnSync([process.execPath, ...rest], { stdout: "pipe" }).stdout.toString();
    expect(JSON.parse(out)).toEqual(args);
  });
});
