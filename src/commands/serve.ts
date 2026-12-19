import { loadConfig } from "@/config/load.ts";
import { ConfigError } from "@/config/parse.ts";
import { startPresenceServer } from "@/presence/server.ts";

/** ServeCommandOptions are the flags `wboard serve` takes. */
export interface ServeCommandOptions {
  config?: string;
  org?: string;
  host: string;
  port: number;
}

/** serveCommand runs a presence server for one org's members until the process is stopped. */
export async function serveCommand(options: ServeCommandOptions): Promise<void> {
  const org = options.org ?? loadConfig(options.config).config.org;
  if (!org) throw new ConfigError("serve needs --org or a config with org");
  const { url } = await startPresenceServer({ org, hostname: options.host, port: options.port });
  process.stdout.write(`wboard serve: ${url} for members of ${org}\n`);
}
