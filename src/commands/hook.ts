import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text as readAll } from "node:stream/consumers";
import { attachedTask, hookSession } from "@/commands/attach.ts";
import { holdInput, presenceFor } from "@/commands/claim.ts";
import { inboxOutput } from "@/commands/hook-inbox.ts";
import { isSessionUrl } from "@/core/sessions.ts";
import type { PresenceClient } from "@/presence/client.ts";
import { createMessageClient, type Waiting } from "@/presence/messages.ts";

/** HookAction is what one hook event does to the task's presence. */
export type HookAction = "start" | "beat" | "end" | "none";

/** HEARTBEAT_MS is the least time between two tool-use heartbeats, so a busy session does not flood the server. */
export const HEARTBEAT_MS = 30_000;

/** HookPayload is a hook's JSON: a Claude Code or Codex hook event on stdin, or a Codex notify as the last argument. */
export type HookPayload = Record<string, unknown>;

/** HookSource is the harness that sent a payload. */
export type HookSource = "claude" | "codex";

const BEATS = new Set(["UserPromptSubmit", "PostToolUse", "Stop", "agent-turn-complete"]);

/** hookAction maps a Claude Code or Codex hook event, or a Codex notify payload, to an action. */
export function hookAction(payload: HookPayload): HookAction {
  const event = String(payload.hook_event_name ?? payload.type);
  if (event === "SessionStart") return "start";
  if (event === "SessionEnd") return "end";
  return BEATS.has(event) ? "beat" : "none";
}

/**
 * hookSource says which harness sent a payload. Codex hooks use Claude Code's event names, so a Codex hook is told
 * apart by its `turn_id` or its `rollout-*.jsonl` transcript. A payload without `hook_event_name` is a Codex notify.
 */
export function hookSource(payload: HookPayload): HookSource {
  if (payload.hook_event_name === undefined || typeof payload.turn_id === "string") return "codex";
  const transcript = typeof payload.transcript_path === "string" ? payload.transcript_path : "";
  return /(^|[\\/])rollout-[^\\/]*\.jsonl$/.test(transcript) ? "codex" : "claude";
}

/** hookSessionId is the harness's own session id: `session_id` in hook events, `thread-id` in a Codex notify. */
export function hookSessionId(payload: HookPayload): string {
  const id = payload.session_id ?? payload["thread-id"] ?? payload.thread_id;
  return typeof id === "string" && id !== "" ? id : "unknown";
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

/**
 * hookUrl is the live claude.ai link of a Claude Code session, when Claude Code runs it there (web or Remote Control)
 * and sets CLAUDE_CODE_BRIDGE_SESSION_ID to its `session_…` id. Otherwise none: a local `session_id` is not a link.
 */
export function hookUrl(env: Record<string, string | undefined> = process.env): string | undefined {
  const url = `https://claude.ai/code/${env.CLAUDE_CODE_BRIDGE_SESSION_ID ?? ""}`;
  return isSessionUrl(url) ? url : undefined;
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
function hookTarget(payload: HookPayload, deps: HookDeps): HookTarget | undefined {
  const id = hookSessionId(payload);
  const task = process.env.WBOARD_TASK;
  if (task) return { task, session: process.env.WBOARD_SESSION ?? hookSession(id) };
  const attached = id === "unknown" ? undefined : (deps.attached ?? attachedTask)(id);
  return attached ? { task: attached, session: hookSession(id) } : undefined;
}

/** runHook applies one hook event to WBOARD_TASK, or to the task `wboard attach` tied the session to. */
export async function runHook(payload: HookPayload, deps: HookDeps): Promise<HookAction> {
  const action = hookAction(payload);
  const target = action === "none" ? undefined : hookTarget(payload, deps);
  if (!target) return "none";
  const { task, session } = target;
  if (action === "end") return (await deps.presence().release(task, session), action);
  if (action === "beat" && throttled(session, deps.now())) return "none";
  const note = action === "start" ? "session started" : undefined;
  const from = hookSource(payload);
  const harness = process.env.WBOARD_HARNESS ?? (from === "claude" ? "claude-code" : "codex");
  const agent = process.env.WBOARD_AGENT ?? from;
  const url = from === "claude" ? hookUrl() : undefined;
  await deps.presence().put(holdInput(task, { session, note, harness, agent, url }, "coding"));
  return action;
}

/** readPayload reads the hook's JSON from stdin (hook events) or from the last argument (Codex notify). */
async function readPayload(arg: string | undefined): Promise<HookPayload> {
  const raw = arg ?? (await readAll(process.stdin));
  try {
    const value: unknown = JSON.parse(raw || "{}");
    return typeof value === "object" && value !== null ? (value as HookPayload) : {};
  } catch {
    return {};
  }
}

/** waitingFor counts the messages for the session a hook speaks for, the one its heartbeats hold a task as. */
async function waitingFor(payload: HookPayload, config: string | undefined): Promise<Waiting> {
  const { server, token } = presenceFor(config);
  const session = process.env.WBOARD_SESSION ?? hookSession(hookSessionId(payload));
  return createMessageClient(server, token, session).waiting();
}

/**
 * hook runs `wboard hook`: heartbeats, then, for Claude Code, unread messages as hook output. It always exits 0 and
 * gives up after 5 seconds, so it can never block the harness or fail a tool call.
 */
export async function hook(options: { config?: string; payload?: string }): Promise<void> {
  const timeout = setTimeout(() => process.exit(0), 5_000);
  try {
    const payload = await readPayload(options.payload);
    await runHook(payload, { presence: () => presenceFor(options.config).client, now: Date.now }).catch(
      (error: unknown) =>
        process.stderr.write(`wboard hook: ${error instanceof Error ? error.message : String(error)}\n`),
    );
    const output = await inboxOutput(payload, { waiting: () => waitingFor(payload, options.config), now: Date.now });
    if (output) process.stdout.write(`${JSON.stringify(output)}\n`);
  } catch {
    // Reading the payload or the inbox cache failed: stay quiet, as a hook that cannot help must.
  } finally {
    clearTimeout(timeout);
  }
}
