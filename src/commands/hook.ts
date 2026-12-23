import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text as readAll } from "node:stream/consumers";
import type { HookPayload } from "@/agent/contract.ts";
import { agentFor, hookAgent } from "@/agent/registry.ts";
import { attachedHarness, attachedTask, forgetHarness, harnessesPath, hookSession } from "@/commands/attach.ts";
import { holdInput, presenceFor } from "@/commands/claim.ts";
import { inboxOutput } from "@/commands/hook-inbox.ts";
import type { PresenceClient } from "@/presence/client.ts";
import { createMessageClient, type Waiting } from "@/presence/messages.ts";

/** HookAction is what one hook event does to the task's presence. */
export type HookAction = "start" | "beat" | "end" | "none";

/** HEARTBEAT_MS is the least time between two tool-use heartbeats, so a busy session does not flood the server. */
export const HEARTBEAT_MS = 30_000;

export type { HookPayload };

const BEATS = new Set(["UserPromptSubmit", "PostToolUse", "Stop", "agent-turn-complete"]);

/** hookAction maps a Claude Code or Codex hook event, or a Codex notify payload, to an action. */
export function hookAction(payload: HookPayload): HookAction {
  const event = String(payload.hook_event_name ?? payload.type);
  if (event === "SessionStart") return "start";
  if (event === "SessionEnd") return "end";
  return BEATS.has(event) ? "beat" : "none";
}

/** hookSource is the board's name for the agent that sent a payload. */
export const hookSource = (payload: HookPayload): string => hookAgent(payload).agent;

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

/** hookUrl is a Claude Code session's claude.ai link; its adapter defines it. */
export { claudeSessionUrl as hookUrl } from "@/agent/claude-code.ts";

/** HookDeps lets tests replace the presence client, the clock, and the attached-session lookup. */
export interface HookDeps {
  presence: () => PresenceClient;
  now: () => number;
  /** attached returns the task `wboard attach` tied a session id to (default: the per-user sessions file). */
  attached?: (id: string) => string | undefined;
  /** harnesses is the file of the harnesses `wboard attach` was given (default: the per-user one). */
  harnesses?: string;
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
  if (task) return { task, session: process.env.WBOARD_SESSION || hookSession(id) };
  const attached = id === "unknown" ? undefined : (deps.attached ?? attachedTask)(id);
  return attached ? { task: attached, session: hookSession(id) } : undefined;
}

/** runHook applies one hook event to WBOARD_TASK, or to the task `wboard attach` tied the session to. */
export async function runHook(payload: HookPayload, deps: HookDeps): Promise<HookAction> {
  const action = hookAction(payload);
  const target = action === "none" ? undefined : hookTarget(payload, deps);
  if (!target) return "none";
  const { task, session } = target;
  const names = deps.harnesses ?? harnessesPath();
  if (action === "end") {
    // Before the release, so a server that cannot be reached leaves no entry behind.
    forgetHarness(hookSessionId(payload), names);
    return (await deps.presence().release(task, session), action);
  }
  if (action === "beat" && throttled(session, deps.now())) return "none";
  const note = action === "start" ? "session started" : undefined;
  const from = hookAgent(payload);
  // A harness that was named, in the environment or to `attach`, is who acts; only without one is it the sender.
  const named = process.env.WBOARD_HARNESS ?? attachedHarness(hookSessionId(payload), names);
  const harness = named ?? from.id;
  const agent = process.env.WBOARD_AGENT ?? (named ? agentFor(named).agent : from.agent);
  const url = from.presence.sessionUrl?.(process.env);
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
  const session = process.env.WBOARD_SESSION || hookSession(hookSessionId(payload));
  return createMessageClient(server, token, session).waiting();
}

/**
 * hook runs `wboard hook`: heartbeats, then unread messages as hook output, for an agent that reads it. It always exits 0 and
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
