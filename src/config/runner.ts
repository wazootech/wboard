import { ConfigError } from "@/config/parse.ts";
import type { RunnerConfig } from "@/config/types.ts";

const HARNESS = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** parseRunner checks the `runner:` section of `wboard.yml`, or returns undefined when there is none. */
export function parseRunner(value: unknown): RunnerConfig | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null) throw new ConfigError("runner: must be a map");
  const { root, harnesses } = value as Record<string, unknown>;
  if (typeof root !== "string" || root.trim() === "") throw new ConfigError("runner.root: must be a folder path");
  if (typeof harnesses !== "object" || harnesses === null || Array.isArray(harnesses)) {
    throw new ConfigError("runner.harnesses: must map harness names to commands");
  }
  const out: Record<string, string[]> = {};
  for (const [name, command] of Object.entries(harnesses)) {
    if (!HARNESS.test(name)) throw new ConfigError(`runner.harnesses: "${name}" is not a harness name`);
    const ok = Array.isArray(command) && command.length > 0 && command.every((part) => typeof part === "string");
    if (!ok) throw new ConfigError(`runner.harnesses.${name}: must be a list like [claude, "{prompt}"]`);
    out[name] = command;
  }
  if (Object.keys(out).length === 0) throw new ConfigError("runner.harnesses: list at least one harness");
  return { root: root.trim(), harnesses: out };
}
