import { loadConfig } from "@/config/load.ts";
import { buildBoard } from "@/core/board.ts";
import { createGitHub, githubToken } from "@/github/client.ts";
import { collectTasks } from "@/github/sources.ts";
import { createPresenceClient } from "@/presence/client.ts";
import { PresenceMirror } from "@/presence/holders.ts";
import { formatBoard } from "@/output/text.ts";

/** LsOptions are the flags `wboard ls` takes. */
export interface LsOptions {
  config?: string;
  json: boolean;
  done: boolean;
}

/** ls prints the board once: every task from the configured sources, grouped by stage, with holders when configured. */
export async function ls(options: LsOptions): Promise<void> {
  const { config } = loadConfig(options.config);
  const token = githubToken();
  const mirror = new PresenceMirror();
  const [tasks, records] = await Promise.all([
    collectTasks(createGitHub(token), config),
    config.server ? createPresenceClient(config.server, token).list() : Promise.resolve([]),
  ]);
  mirror.apply({ type: "snapshot", records });
  const columns = buildBoard(tasks, mirror.holders());
  if (options.json) process.stdout.write(`${JSON.stringify(columns, null, 2)}\n`);
  else process.stdout.write(formatBoard(columns, { done: options.done }));
}
