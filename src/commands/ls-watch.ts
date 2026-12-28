import { loadConfig } from "@/config/load.ts";
import { buildBoard } from "@/core/board.ts";
import type { Task } from "@/core/task.ts";
import { createGitHub, githubToken } from "@/github/client.ts";
import { collectTasks } from "@/github/sources.ts";
import { frame } from "@/output/render.ts";
import { createPresenceClient } from "@/presence/client.ts";
import { PresenceMirror } from "@/presence/holders.ts";
import { withSources } from "@/presence/sources.ts";

/** LsWatchOptions are the flags `wboard ls --watch` takes. */
export interface LsWatchOptions {
  config?: string;
  done: boolean;
  /** Seconds between GitHub refetches. */
  interval: number;
}

/**
 * lsWatch redraws the board until the process is stopped: whenever presence changes, and after each GitHub refetch.
 * A terminal is cleared and redrawn; a pipe gets a fresh block of lines per redraw, followed by a blank line.
 */
export function lsWatch(options: LsWatchOptions, tty = process.stdout.isTTY === true): void {
  const { config } = loadConfig(options.config);
  const token = githubToken();
  const github = createGitHub(token);
  const mirror = new PresenceMirror();
  let tasks: Task[] | undefined;
  const draw = () => {
    if (tasks) process.stdout.write(frame(buildBoard(tasks, mirror.holders()), { tty, done: options.done }));
  };
  const refresh = async () => {
    try {
      tasks = await collectTasks(github, await withSources(config, token));
      draw();
    } catch (error) {
      // Keep watching: the next refetch may work.
      process.stderr.write(`wboard: ${error instanceof Error ? error.message : String(error)}\n`);
    }
  };
  if (config.server) {
    createPresenceClient(config.server, token).watch((event) => {
      mirror.apply(event);
      draw();
    });
  }
  void refresh();
  setInterval(() => void refresh(), options.interval * 1000);
}
