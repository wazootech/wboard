import { ConfigError } from "@/config/parse.ts";
import type { HostConfig } from "@/config/types.ts";

const HARNESS = /^[a-z0-9][a-z0-9-]{0,39}$/;

/**
 * parseHost checks the `host:` section of `wboard.yml`, or returns undefined when there is none. `name` is the key the
 * section was written under, `host` or the old alias `runner`, so errors name what the file says.
 */
export function parseHost(value: unknown, name = "host"): HostConfig | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null) throw new ConfigError(`${name}: must be a map`);
  const { root, harnesses, runs } = value as Record<string, unknown>;
  if (typeof root !== "string" || root.trim() === "") throw new ConfigError(`${name}.root: must be a folder path`);
  const out = commands(harnesses, `${name}.harnesses`, '[claude, "{prompt}"]');
  if (Object.keys(out).length === 0) throw new ConfigError(`${name}.harnesses: list at least one harness`);
  if (runs === undefined || runs === null) return { root: root.trim(), harnesses: out };
  return { root: root.trim(), harnesses: out, runs: commands(runs, `${name}.runs`, '[claude, -p, "{prompt}"]') };
}

/** commands checks a map of harness names to argument lists, such as `harnesses` or `runs`. */
function commands(value: unknown, where: string, example: string): Record<string, string[]> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ConfigError(`${where}: must map harness names to commands`);
  }
  const out: Record<string, string[]> = {};
  for (const [harness, command] of Object.entries(value)) {
    if (!HARNESS.test(harness)) throw new ConfigError(`${where}: "${harness}" is not a harness name`);
    const ok = Array.isArray(command) && command.length > 0 && command.every((part) => typeof part === "string");
    if (!ok) throw new ConfigError(`${where}.${harness}: must be a list like ${example}`);
    out[harness] = command;
  }
  return out;
}
