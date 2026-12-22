import { hostname } from "node:os";
import { loadConfig } from "@/config/load.ts";
import { ConfigError } from "@/config/parse.ts";
import { holdBody } from "@/core/hold.ts";
import type { Activity } from "@/core/activity.ts";
import { parseTaskId } from "@/core/task.ts";
import type { WorkItemRef } from "@/core/scm/types.ts";
import { githubAssign } from "@/github/assign.ts";
import { GitHubError, githubToken } from "@/github/client.ts";
import { transitionalDirectory } from "@/github/directory.ts";
import { createPresenceClient, type PresenceClient } from "@/presence/client.ts";
import type { PresenceInput } from "@/presence/types.ts";

/** HoldOptions are the flags `claim` and `update` take. */
export interface HoldOptions {
  config?: string;
  harness?: string;
  agent?: string;
  session?: string;
  activity?: string;
  note?: string;
  /** The live session's claude.ai link. */
  url?: string;
}

/** machineName is this computer's name, reduced to the characters presence accepts. */
export const machineName = (): string =>
  hostname()
    .replace(/[^A-Za-z0-9._-]/g, "-")
    .slice(0, 60) || "machine";

/** presenceFor returns a client for the configured server, the server, and the token it uses. */
export function presenceFor(configPath?: string): { client: PresenceClient; server: string; token: string } {
  const { config } = loadConfig(configPath);
  if (!config.server) throw new ConfigError("wboard.yml has no server; presence needs one");
  const token = githubToken();
  return { client: createPresenceClient(config.server, token), server: config.server, token };
}

/** holdInput builds a claim body from flags and the environment (WBOARD_SESSION, WBOARD_HARNESS, WBOARD_AGENT). */
export function holdInput(task: string, options: HoldOptions, defaultActivity: Activity): PresenceInput {
  const harness = options.harness ?? process.env.WBOARD_HARNESS ?? "human";
  // An empty one, as from an unset shell variable, counts as left out.
  const session = options.session || process.env.WBOARD_SESSION || `${machineName()}:${harness}`;
  const agent = options.agent ?? process.env.WBOARD_AGENT;
  return holdBody(task, { ...options, harness, agent, session, machine: machineName() }, defaultActivity);
}

/** assignIfFree assigns the issue to the token's user when nobody is assigned. Failure is reported, not fatal. */
export async function assignIfFree(token: string, task: string, login: string): Promise<string | undefined> {
  const parsed = parseTaskId(task);
  if (!parsed) return undefined;
  const directory = transitionalDirectory(token);
  let repo: Awaited<ReturnType<typeof directory.resolve>>;
  try {
    repo = await directory.resolve(`${parsed.owner}/${parsed.repo}`);
  } catch (error) {
    const status = error instanceof Error ? /HTTP (\d+)/.exec(error.message)?.[1] : undefined;
    // A GitHubError with no status is an answer wboard cannot read, not a lost one.
    const why = error instanceof GitHubError ? "an unreadable reply" : "network error or timeout";
    return `could not read ${task} to assign it (${status ? `HTTP ${status}` : why})`;
  }
  if (!repo) return `could not read ${task} to assign it (HTTP 404)`;
  const item: WorkItemRef = { repo, kind: "issue", id: String(parsed.number) };
  // The wrapper has only the login, so `account` is the login and the result's `as` must not be recorded.
  const result = await githubAssign({ token, directory })({ item, account: login, handle: login, onlyIfFree: true });
  return result.ok ? undefined : result.detail;
}

/** claim takes a task, assigning it on GitHub when unassigned unless `assign` is false. */
export async function claim(task: string, options: HoldOptions & { assign: boolean }): Promise<void> {
  const { client, token } = presenceFor(options.config);
  const record = await client.put(holdInput(task, options, "claimed"));
  process.stdout.write(`claimed ${record.task} as ${record.agent ? `${record.agent} via ` : ""}${record.login}\n`);
  const warning = options.assign ? await assignIfFree(token, record.task, record.login) : undefined;
  if (warning) process.stderr.write(`wboard: ${warning}\n`);
}

/** update renews a claim with a new activity or note. It claims the task if nobody holds it. */
export async function update(task: string, options: HoldOptions): Promise<void> {
  const { client } = presenceFor(options.config);
  const record = await client.put(holdInput(task, options, "coding"));
  process.stdout.write(`${record.task}: ${record.activity}${record.note ? ` - ${record.note}` : ""}\n`);
}

/** release lets go of a task. */
export async function release(task: string, options: { config?: string; session?: string }): Promise<void> {
  const id = parseTaskId(task)?.id;
  if (!id) throw new ConfigError(`not a work item ID: ${task} (expected owner/repo#123)`);
  // Only a session the caller knows is sent, never the made-up default of a claim.
  await presenceFor(options.config).client.release(id, options.session || process.env.WBOARD_SESSION);
  process.stdout.write(`released ${id}\n`);
}
