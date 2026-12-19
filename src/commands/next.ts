import { loadConfig } from "@/config/load.ts";
import { suggestNext, type Suggestion } from "@/core/next.ts";
import { createGitHub, GitHubError, githubToken } from "@/github/client.ts";
import { collectTasks } from "@/github/sources.ts";
import { githubReadActor } from "@/github/viewer.ts";
import { emit, renderNext } from "@/output/render.ts";
import { createPresenceClient } from "@/presence/client.ts";

/** viewerLogin asks GitHub whose token this is; empty when GitHub names no one. */
export async function viewerLogin(token: string): Promise<string> {
  const actor = await githubReadActor(token)();
  if (actor.state === "unknown") throw new GitHubError(actor.reason);
  return actor.state === "present" ? actor.value.handle : "";
}

/** findNext reads the board and presence, and returns suggestions for the token's user. */
export async function findNext(configPath: string | undefined, limit: number): Promise<Suggestion[]> {
  const { config } = loadConfig(configPath);
  const token = githubToken();
  const [tasks, records, login] = await Promise.all([
    collectTasks(createGitHub(token), config),
    config.server ? createPresenceClient(config.server, token).list() : Promise.resolve([]),
    viewerLogin(token),
  ]);
  return suggestNext(tasks, new Set(records.map((record) => record.task)), login, limit);
}

/** NextOptions are the flags `wboard next` takes. */
export interface NextOptions {
  config?: string;
  json: boolean;
  limit: number;
}

/** next prints what to pick up next, and returns 1 when there is nothing to suggest. */
export async function next(options: NextOptions, tty = process.stdout.isTTY === true): Promise<number> {
  return emit(renderNext(await findNext(options.config, options.limit), { json: options.json, tty }));
}
