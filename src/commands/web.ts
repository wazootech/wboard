import { loadConfig } from "@/config/load.ts";
import { buildBoard } from "@/core/board.ts";
import { createGitHub, githubToken } from "@/github/client.ts";
import { collectTasks } from "@/github/sources.ts";
import { createPresenceClient } from "@/presence/client.ts";
import { PresenceMirror } from "@/presence/holders.ts";
import type { StartRequest } from "@/web/actions.ts";
import { cached, serve } from "@/web/server.ts";

/** WebCommandOptions are the flags `wboard web` takes. */
export interface WebCommandOptions {
  config?: string;
  port: number;
}

/**
 * web serves the board at a local address until the process is stopped. Tasks are fetched with your token and reused
 * for 30 seconds. With a presence server configured, holders update live and the page is told to redraw.
 */
export function web(options: WebCommandOptions): void {
  const { config } = loadConfig(options.config);
  const token = githubToken();
  const tasks = cached(() => collectTasks(createGitHub(token), config), 30_000);
  const mirror = new PresenceMirror();
  const listeners = new Set<() => void>();
  const presence = config.server ? createPresenceClient(config.server, token) : undefined;
  const actions = presence && {
    token: crypto.randomUUID(),
    runners: () => presence.runners(),
    start: (request: StartRequest) => presence.start(request),
  };
  if (presence) {
    presence.watch((event) => {
      mirror.apply(event);
      for (const listener of listeners) listener();
    });
  }
  const { url } = serve(
    {
      board: async () => buildBoard(await tasks(), mirror.holders()),
      subscribe: (listener) => (listeners.add(listener), () => listeners.delete(listener)),
      actions,
    },
    options.port,
  );
  process.stdout.write(`wboard web: ${url}${config.server ? ` (presence: ${config.server})` : ""}\n`);
}
