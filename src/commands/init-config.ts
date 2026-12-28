import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { stringify } from "yaml";
import { UsageError } from "@/cli/options.ts";
import { loadConfig } from "@/config/load.ts";
import { ConfigError, parseConfig } from "@/config/parse.ts";
import type { Config } from "@/config/types.ts";
import type { Ask, Step } from "@/commands/init-step.ts";

/** BoardFlags are the flags that say which board to join. */
export interface BoardFlags {
  config?: string;
  org?: string;
  server?: string;
}

/** initPath is the file init writes: the one named, else the one in the home folder, never one in this folder. */
export const initPath = (explicit?: string): string =>
  resolve(explicit ?? (process.env.WBOARD_CONFIG || join(homedir(), ".config", "wboard", "wboard.yml")));

/** orgOf reads the org from a hosted board's address, `https://<host>/<org>`; empty when it names none. */
function orgOf(server: string): string {
  if (!URL.canParse(server)) throw new ConfigError(`${server} is not a board's address, such as https://<host>/<org>`);
  return new URL(server).pathname.split("/").find(Boolean) ?? "";
}

function keep(path: string, flags: BoardFlags): Step<Config> {
  const { config } = loadConfig(path);
  if (!config.server) return { mark: "fix", text: `${path} has no server:; add your board's address to it` };
  const other =
    (flags.server && flags.server.replace(/\/+$/, "") !== config.server) ||
    (flags.org && flags.org.toLowerCase() !== config.org.toLowerCase());
  if (other) {
    return { mark: "fix", text: `${path} is for ${config.org} at ${config.server}; it was not changed, so edit it` };
  }
  return { mark: "ok", text: `${path} is there, and was not changed`, value: config };
}

/** configStep writes a `wboard.yml` with only `org` and `server`, or keeps the file that is there as it is. */
export async function configStep(flags: BoardFlags, ask?: Ask): Promise<Step<Config>> {
  const path = initPath(flags.config);
  if (existsSync(path)) return keep(path, flags);
  const server = flags.server ?? (await ask?.("Your board's address (https://<host>/<org>): "));
  if (!server) throw new UsageError("wboard init: name your board with --server https://<host>/<org>");
  const org = flags.org ?? orgOf(server);
  if (!org) throw new UsageError(`wboard init: ${server} does not end in an org; name it with --org`);
  const config = parseConfig({ org, server }, { serverSources: true });
  mkdirSync(dirname(path), { recursive: true });
  // wx: a file that appeared since the check above is never overwritten.
  writeFileSync(path, stringify({ org: config.org, server: config.server }), { flag: "wx" });
  return { mark: "done", text: `wrote ${path}`, value: config };
}
