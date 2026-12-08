import { loadConfig } from "@/config/load.ts";
import { buildBoard } from "@/core/board.ts";
import { createGitHub, githubToken } from "@/github/client.ts";
import { collectTasks } from "@/github/sources.ts";
import { serve } from "@/web/server.ts";

/** WebCommandOptions are the flags `wboard web` takes. */
export interface WebCommandOptions {
  config?: string;
  port: number;
}

/** web serves the board at a local address until the process is stopped. */
export function web(options: WebCommandOptions): void {
  const { config } = loadConfig(options.config);
  const github = createGitHub(githubToken());
  const { url } = serve(async () => buildBoard(await collectTasks(github, config)), {
    port: options.port,
    cacheMs: 30_000,
  });
  process.stdout.write(`wboard web: ${url}\n`);
}
