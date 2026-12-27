import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { ConfigError, parseConfig } from "@/config/parse.ts";
import type { Config } from "@/config/types.ts";

/** configPaths lists where wboard looks for its config, first match wins. */
export function configPaths(explicit?: string): string[] {
  if (explicit) return [resolve(explicit)];
  const fromEnv = process.env.WBOARD_CONFIG;
  if (fromEnv) return [resolve(fromEnv)];
  return [resolve("wboard.yml"), join(homedir(), ".config", "wboard", "wboard.yml")];
}

/**
 * loadConfig reads and checks the first config file found. `sources` is empty when the file leaves them to its server;
 * a command that reads tasks passes the config through withSources.
 */
export function loadConfig(explicit?: string): { config: Config; path: string } {
  const paths = configPaths(explicit);
  const path = paths.find((candidate) => existsSync(candidate));
  if (!path) throw new ConfigError(`no config found; looked in ${paths.join(", ")}`);
  let document: unknown;
  try {
    // As 0.1.1 read it: `<<:` merges, and a repeated key keeps its last value. Only your own commands read this file, and
    // none of them uses `waivers:` or `models:`. The hosted board has its own reader, which refuses repeats.
    document = parseYaml(readFileSync(path, "utf8"), { merge: true, uniqueKeys: false });
  } catch (error) {
    throw new ConfigError(`${path}: not valid YAML: ${error instanceof Error ? error.message : String(error)}`);
  }
  return { config: parseConfig(document, { serverSources: true }), path };
}
