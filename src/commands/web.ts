import { loadConfig } from "@/config/load.ts";
import { buildBoard } from "@/core/board.ts";
import { TaskCache } from "@/core/task-cache.ts";
import { viewerLogin } from "@/commands/next.ts";
import { githubToken } from "@/github/client.ts";
import { configKey, taskReader } from "@/github/reader.ts";
import { createPresenceClient } from "@/presence/client.ts";
import { PresenceMirror } from "@/presence/holders.ts";
import type { StartRequest } from "@/web/actions.ts";
import { type BoardStream, type BoardView, serve } from "@/web/server.ts";

/** WebCommandOptions are the flags `wboard web` takes. */
export interface WebCommandOptions {
  config?: string;
  port: number;
}

/**
 * web serves the board at a local address until the process is stopped. Tasks are read with your token and kept in
 * memory, refreshed as the hosted board's are; a cold read streams to the page a band at a time. With a presence
 * server configured, holders update live and the page is told to redraw.
 */
export async function web(options: WebCommandOptions): Promise<void> {
  const { config } = loadConfig(options.config);
  const token = githubToken();
  const warn = (error: unknown) =>
    process.stderr.write(`wboard web: ${error instanceof Error ? error.message : error}\n`);
  const cache = new TaskCache({ now: Date.now, load: () => undefined, save() {}, background() {}, warn });
  const reader = taskReader(token, config);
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
  const stream: BoardStream = (emit) =>
    cache.read(configKey(config), reader, ({ tasks, readAt, done }) =>
      emit({ columns: buildBoard(tasks, mirror.holders()), readAt, done }),
    );
  const board = async () => {
    let last: BoardView | undefined;
    await stream((view) => (last = view));
    return last?.columns ?? [];
  };
  // The login only drives the page title's count, so a slow or failed lookup shows no count rather than stopping the board.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const login = await Promise.race([
    viewerLogin(token),
    new Promise<string>((_, reject) => {
      timer = setTimeout(() => reject(new Error("timed out")), 5000);
    }),
  ])
    .catch((error) => {
      warn(
        `could not look up your GitHub login, so the page title shows no count: ${error instanceof Error ? error.message : error}`,
      );
      return "";
    })
    .finally(() => clearTimeout(timer));
  const { url } = serve(
    {
      board,
      stream,
      subscribe: (listener) => (listeners.add(listener), () => listeners.delete(listener)),
      actions,
      login,
    },
    options.port,
  );
  process.stdout.write(`wboard web: ${url}${config.server ? ` (presence: ${config.server})` : ""}\n`);
}
