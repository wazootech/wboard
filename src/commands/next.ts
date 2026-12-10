import { loadConfig } from "@/config/load.ts";
import { suggestNext, type Suggestion } from "@/core/next.ts";
import { createGitHub, githubToken } from "@/github/client.ts";
import { collectTasks } from "@/github/sources.ts";
import { emit, NOTHING_NEXT, renderNext, suggestionText } from "@/output/render.ts";
import { createPresenceClient } from "@/presence/client.ts";

/** viewerLogin asks GitHub whose token this is. */
export async function viewerLogin(token: string): Promise<string> {
  const data = (await createGitHub(token).graphql("query { viewer { login } }", {})) as { viewer?: { login?: string } };
  return data?.viewer?.login ?? "";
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

/** formatSuggestions prints one suggestion per line, with its reason, for the MCP tool. */
export function formatSuggestions(suggestions: Suggestion[]): string {
  if (suggestions.length === 0) return NOTHING_NEXT;
  return suggestionText(suggestions);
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
