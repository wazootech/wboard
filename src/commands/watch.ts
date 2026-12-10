import { loadConfig } from "@/config/load.ts";
import { ConfigError } from "@/config/parse.ts";
import { githubToken } from "@/github/client.ts";
import { changeJson, changeLine } from "@/output/events.ts";
import { ChangeTracker } from "@/presence/changes.ts";
import { createPresenceClient, type PresenceClient } from "@/presence/client.ts";

/** WatchOptions are the flags `wboard watch` takes. */
export interface WatchOptions {
  config?: string;
  json: boolean;
}

/** watchChanges prints each presence change through `write` until the returned function is called. */
export function watchChanges(
  client: Pick<PresenceClient, "watch">,
  json: boolean,
  write: (line: string) => void,
): () => void {
  const tracker = new ChangeTracker();
  return client.watch((event) => {
    for (const change of tracker.changes(event)) write(json ? changeJson(change) : changeLine(change));
  });
}

/** watch prints one line per presence change until the process is stopped. It needs `server:` in the config. */
export function watch(options: WatchOptions): void {
  const { config } = loadConfig(options.config);
  if (!config.server) throw new ConfigError("watch needs a presence server: set server: in wboard.yml");
  const client = createPresenceClient(config.server, githubToken());
  watchChanges(client, options.json, (line) => void process.stdout.write(line));
}
