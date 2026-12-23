import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { agentFor, DEFAULT_AGENT } from "@/agent/registry.ts";
import { assignIfFree, type HoldOptions, holdInput, presenceFor } from "@/commands/claim.ts";
import { ConfigError } from "@/config/parse.ts";

/** AttachOptions are the flags `attach` takes. `session` is the harness's own session id. */
export interface AttachOptions extends HoldOptions {
  assign: boolean;
  /** clear forgets the session instead of attaching it. */
  clear: boolean;
}

/** SessionMap maps a harness session id to the task it is attached to. */
export type SessionMap = Record<string, string>;

const configDir = (): string => join(homedir(), ".config", "wboard");

/** sessionsPath is the per-user file of attached sessions. It never leaves the machine. */
export const sessionsPath = (dir = configDir()): string => join(dir, "sessions.json");

/**
 * harnessesPath holds the harness named for an attached session, beside the sessions file, whose shape an older wboard
 * also reads.
 */
export const harnessesPath = (dir = configDir()): string => join(dir, "harnesses.json");

/** hookSession is the presence session name `wboard hook` uses for a harness session id. */
export const hookSession = (id: string): string => `hook-${id}`;

/** readSessions reads the attached sessions, or none when the file is missing or broken. */
export function readSessions(file = sessionsPath()): SessionMap {
  try {
    const value: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter((entry) => typeof entry[1] === "string"));
  } catch {
    return {};
  }
}

/** attachedTask returns the task a session is attached to, if any. */
export const attachedTask = (id: string, file = sessionsPath()): string | undefined => readSessions(file)[id];

/** attachedHarness returns the harness named when a session was attached, if one was. */
export const attachedHarness = (id: string, file = harnessesPath()): string | undefined => readSessions(file)[id];

/** writeSession attaches a session to a task, or forgets it when `task` is undefined. */
export function writeSession(id: string, task: string | undefined, file = sessionsPath()): void {
  const sessions = readSessions(file);
  if (task) sessions[id] = task;
  else delete sessions[id];
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(sessions, null, 2)}\n`);
}

/**
 * forgetHarness drops a session's named harness, so the file does not grow for ever. It never throws: a file that
 * cannot be written must not fail a hook or a detach.
 */
export function forgetHarness(id: string, file = harnessesPath()): void {
  if (attachedHarness(id, file) === undefined) return;
  try {
    writeSession(id, undefined, file);
  } catch {
    // The entry stays; the next end or detach of this session tries again.
  }
}

/** keepHarness records a session's named harness. Like forgetHarness it never throws: the session is attached. */
function keepHarness(id: string, harness: string, file: string): void {
  try {
    writeSession(id, harness, file);
  } catch {
    // Without the entry, the session's hooks say who sent them.
  }
}

/** attachNames is the harness and agent an attached session is claimed as: the flags, then the environment. */
export function attachNames(options: HoldOptions, env: Record<string, string | undefined> = process.env) {
  const harness = options.harness ?? env.WBOARD_HARNESS ?? DEFAULT_AGENT.id;
  return { harness, agent: options.agent ?? env.WBOARD_AGENT ?? agentFor(harness).agent };
}

/** AttachDeps lets tests replace the presence client and the folder of the attached sessions. */
export interface AttachDeps {
  presence?: typeof presenceFor;
  dir?: string;
}

/** attach claims a task for a running session and records it, so `wboard hook` sends that session's heartbeats. */
export async function attach(task: string | undefined, options: AttachOptions, deps: AttachDeps = {}): Promise<void> {
  const id = options.session;
  if (!id) throw new ConfigError("--session is required: the harness's session id");
  const [sessions, harnesses] = [sessionsPath(deps.dir), harnessesPath(deps.dir)];
  if (options.clear) {
    writeSession(id, undefined, sessions);
    forgetHarness(id, harnesses);
    process.stdout.write(`detached ${id}\n`);
    return;
  }
  if (!task) throw new ConfigError("name a work item: owner/repo#123");
  const { client, token } = (deps.presence ?? presenceFor)(options.config);
  const { harness, agent } = attachNames(options);
  const record = await client.put(holdInput(task, { ...options, harness, agent, session: hookSession(id) }, "coding"));
  writeSession(id, record.task, sessions);
  // Only a harness that was named is kept: without one, a hook says who sent it.
  if (options.harness ?? process.env.WBOARD_HARNESS) keepHarness(id, harness, harnesses);
  else forgetHarness(id, harnesses);
  process.stdout.write(
    `attached ${id} to ${record.task} as ${record.agent ? `${record.agent} via ` : ""}${record.login}\n`,
  );
  const warning = options.assign ? await assignIfFree(token, record.task, record.login) : undefined;
  if (warning) process.stderr.write(`wboard: ${warning}\n`);
}
