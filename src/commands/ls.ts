import { loadConfig } from "@/config/load.ts";
import { buildBoard } from "@/core/board.ts";
import { createGitHub, githubToken } from "@/github/client.ts";
import { collectTasks } from "@/github/sources.ts";
import { emit, renderBoard } from "@/output/render.ts";
import { createPresenceClient } from "@/presence/client.ts";
import { PresenceMirror } from "@/presence/holders.ts";
import { withSources } from "@/presence/sources.ts";

/** LsOptions are the flags `wboard ls` takes. */
export interface LsOptions {
  config?: string;
  json: boolean;
  done: boolean;
}

/**
 * ls prints the board once: every task from the configured sources, with holders when configured. A terminal gets the
 * view grouped by column; a pipe gets one tab-separated card per line. It returns 1 when there are no cards to show.
 */
export async function ls(options: LsOptions, tty = process.stdout.isTTY === true): Promise<number> {
  const { config: local } = loadConfig(options.config);
  const token = githubToken();
  const config = await withSources(local, token);
  const mirror = new PresenceMirror();
  const [tasks, records] = await Promise.all([
    collectTasks(createGitHub(token), config),
    config.server ? createPresenceClient(config.server, token).list() : Promise.resolve([]),
  ]);
  mirror.apply({ type: "snapshot", records });
  return emit(renderBoard(buildBoard(tasks, mirror.holders()), { json: options.json, done: options.done, tty }));
}
