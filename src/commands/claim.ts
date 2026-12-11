import { hostname } from "node:os";
import { loadConfig } from "@/config/load.ts";
import { ConfigError } from "@/config/parse.ts";
import type { PresencePhase } from "@/core/stage.ts";
import { parseTaskId } from "@/core/task.ts";
import { githubToken } from "@/github/client.ts";
import { isSessionUrl } from "@/github/sessions.ts";
import { createPresenceClient, type PresenceClient } from "@/presence/client.ts";
import type { PresenceInput } from "@/presence/types.ts";

/** HoldOptions are the flags `claim` and `update` take. */
export interface HoldOptions {
  config?: string;
  harness?: string;
  agent?: string;
  session?: string;
  phase?: string;
  note?: string;
  /** The live session's claude.ai link. */
  url?: string;
}

/** machineName is this computer's name, reduced to the characters presence accepts. */
export const machineName = (): string =>
  hostname()
    .replace(/[^A-Za-z0-9._-]/g, "-")
    .slice(0, 60) || "machine";

/** presenceFor returns a client for the configured server, and the token it uses. */
export function presenceFor(configPath?: string): { client: PresenceClient; token: string } {
  const { config } = loadConfig(configPath);
  if (!config.server) throw new ConfigError("wboard.yml has no server; presence needs one");
  const token = githubToken();
  return { client: createPresenceClient(config.server, token), token };
}

/** holdInput builds a claim body from flags and the environment (WBOARD_SESSION, WBOARD_HARNESS, WBOARD_AGENT). */
export function holdInput(task: string, options: HoldOptions, defaultPhase: PresencePhase): PresenceInput {
  const id = parseTaskId(task)?.id;
  if (!id) throw new ConfigError(`not a task id: ${task} (expected owner/repo#123)`);
  const harness = options.harness ?? process.env.WBOARD_HARNESS ?? "human";
  const phase = options.phase ?? defaultPhase;
  if (phase !== "claimed" && phase !== "coding") throw new ConfigError("--phase must be claimed or coding");
  const url = options.url || undefined;
  if (url && !isSessionUrl(url)) throw new ConfigError("--url must be a claude.ai/code/session_… link");
  return {
    task: id,
    harness,
    agent: options.agent ?? process.env.WBOARD_AGENT,
    session: options.session ?? process.env.WBOARD_SESSION ?? `${machineName()}:${harness}`,
    machine: machineName(),
    url,
    phase,
    note: options.note,
  };
}

/** assignIfFree assigns the issue to the token's user when nobody is assigned. Failure is reported, not fatal. */
export async function assignIfFree(token: string, task: string, login: string): Promise<string | undefined> {
  const parsed = parseTaskId(task);
  if (!parsed) return undefined;
  const base = `https://api.github.com/repos/${parsed.owner}/${parsed.repo}/issues/${parsed.number}`;
  const headers = { authorization: `bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "wboard" };
  const issue = await fetch(base, { headers });
  if (!issue.ok) return `could not read ${task} to assign it (HTTP ${issue.status})`;
  const { assignees } = (await issue.json()) as { assignees?: unknown[] };
  if (Array.isArray(assignees) && assignees.length > 0) return undefined;
  const result = await fetch(`${base}/assignees`, {
    method: "POST",
    headers,
    body: JSON.stringify({ assignees: [login] }),
  });
  return result.ok ? undefined : `could not assign ${task} (HTTP ${result.status})`;
}

/** claim takes a task, assigning it on GitHub when unassigned unless `assign` is false. */
export async function claim(task: string, options: HoldOptions & { assign: boolean }): Promise<void> {
  const { client, token } = presenceFor(options.config);
  const record = await client.put(holdInput(task, options, "claimed"));
  process.stdout.write(`claimed ${record.task} as ${record.agent ? `${record.agent} via ` : ""}${record.login}\n`);
  const warning = options.assign ? await assignIfFree(token, record.task, record.login) : undefined;
  if (warning) process.stderr.write(`wboard: ${warning}\n`);
}

/** update renews a claim with a new phase or note. It claims the task if nobody holds it. */
export async function update(task: string, options: HoldOptions): Promise<void> {
  const { client } = presenceFor(options.config);
  const record = await client.put(holdInput(task, options, "coding"));
  process.stdout.write(`${record.task}: ${record.phase}${record.note ? ` - ${record.note}` : ""}\n`);
}

/** release lets go of a task. */
export async function release(task: string, options: { config?: string }): Promise<void> {
  const id = parseTaskId(task)?.id;
  if (!id) throw new ConfigError(`not a task id: ${task} (expected owner/repo#123)`);
  await presenceFor(options.config).client.release(id);
  process.stdout.write(`released ${id}\n`);
}
