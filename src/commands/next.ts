import { loadConfig } from "@/config/load.ts";
import { suggestNext, type Suggestion } from "@/core/next.ts";
import { createGitHub, githubToken } from "@/github/client.ts";
import { collectTasks } from "@/github/sources.ts";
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

/** formatSuggestions prints one suggestion per line, with its reason. */
export function formatSuggestions(suggestions: Suggestion[]): string {
  if (suggestions.length === 0) return "Nothing to suggest: every open task is held, assigned, or in a pull request.\n";
  return suggestions.map(({ task, reason }) => `${task.id}  ${task.title}  (${reason})\n  ${task.url}\n`).join("");
}

/** next prints what to pick up next. */
export async function next(options: { config?: string; json: boolean; limit: number }): Promise<void> {
  const suggestions = await findNext(options.config, options.limit);
  process.stdout.write(options.json ? `${JSON.stringify(suggestions, null, 2)}\n` : formatSuggestions(suggestions));
}
