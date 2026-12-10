import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { attachedTask, hookSession } from "@/commands/attach.ts";
import { holdInput, presenceFor } from "@/commands/claim.ts";
import type { PresenceClient } from "@/presence/client.ts";

/** HookAction is what one hook event does to the task's presence. */
export type HookAction = "start" | "beat" | "end" | "none";

/** HEARTBEAT_MS is the least time between two tool-use heartbeats, so a busy session does not flood the server. */
export const HEARTBEAT_MS = 30_000;

/** hookAction maps a Claude Code hook event, or a Codex notify payload, to an action. */
export function hookAction(payload: Record<string, unknown>): HookAction {
  const event = payload.hook_event_name ?? payload.type;
  if (event === "SessionStart") return "start";
  if (event === "SessionEnd") return "end";
  if (event === "PostToolUse" || event === "Stop" || event === "agent-turn-complete") return "beat";
  return "none";
}

/** throttled says whether a heartbeat for `session` ran within HEARTBEAT_MS, and records this one if not. */
export function throttled(session: string, now: number, dir = join(tmpdir(), "wboard-hook")): boolean {
  const file = join(dir, session.replace(/[^A-Za-z0-9._-]/g, "_"));
  try {
    if (now - Number(readFileSync(file, "utf8")) < HEARTBEAT_MS) return true;
  } catch {
    // No earlier heartbeat.
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, String(now));
  return false;
}

/** HookDeps lets tests replace the presence client, the clock, and the attached-session lookup. */
export interface HookDeps {
  presence: () => PresenceClient;
  now: () => number;
  /** attached returns the task `wboard attach` tied a session id to (default: the per-user sessions file). */
  attached?: (id: string) => string | undefined;
}

/** HookTarget is the task a hook event acts on, and the presence session that holds it. */
interface HookTarget {
  task: string;
  session: string;
}

/** hookTarget picks WBOARD_TASK, or else the task the payload's session was attached to. */
function hookTarget(payload: Record<string, unknown>, deps: HookDeps): HookTarget | undefined {
  const id = typeof payload.session_id === "string" ? payload.session_id : undefined;
  const task = process.env.WBOARD_TASK;
  if (task) return { task, session: process.env.WBOARD_SESSION ?? hookSession(id ?? "unknown") };
  const attached = id ? (deps.attached ?? attachedTask)(id) : undefined;
  return attached && id ? { task: attached, session: hookSession(id) } : undefined;
}

/** runHook applies one hook event to WBOARD_TASK, or to the task `wboard attach` tied the session to. */
export async function runHook(payload: Record<string, unknown>, deps: HookDeps): Promise<HookAction> {
  const action = hookAction(payload);
  const target = action === "none" ? undefined : hookTarget(payload, deps);
  if (!target) return "none";
  const { task, session } = target;
  if (action === "end") return (await deps.presence().release(task), action);
  if (action === "beat" && throttled(session, deps.now())) return "none";
  const note = action === "start" ? "session started" : undefined;
  const from = payload.hook_event_name === undefined ? "codex" : "claude";
  const harness = process.env.WBOARD_HARNESS ?? (from === "claude" ? "claude-code" : "codex");
  const agent = process.env.WBOARD_AGENT ?? from;
  await deps.presence().put(holdInput(task, { session, note, harness, agent }, "coding"));
  return action;
}

/** readPayload reads the hook's JSON from stdin (Claude Code) or from the last argument (Codex notify). */
async function readPayload(arg: string | undefined): Promise<Record<string, unknown>> {
  const text = arg ?? (await Bun.stdin.text());
  try {
    const value: unknown = JSON.parse(text || "{}");
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** hook runs `wboard hook`. It always exits 0 and gives up after 5 seconds, so it can never block the harness. */
export async function hook(options: { config?: string; payload?: string }): Promise<void> {
  const timeout = setTimeout(() => process.exit(0), 5_000);
  try {
    const payload = await readPayload(options.payload);
    await runHook(payload, { presence: () => presenceFor(options.config).client, now: Date.now });
  } catch (error) {
    process.stderr.write(`wboard hook: ${error instanceof Error ? error.message : String(error)}\n`);
  } finally {
    clearTimeout(timeout);
  }
}
