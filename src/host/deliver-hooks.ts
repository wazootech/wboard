/**
 * Hooks that settings name (#399), which git 2.54 and later run whatever `core.hooksPath` says. A person's own would
 * run among files the agent wrote, so none stays on for a delivery's local commands.
 */

/** HOOKS are the arguments that list every named hook. */
export const HOOKS = ["config", "-z", "--name-only", "--get-regexp", "^hook\\..+\\.(command|event)$"];

/** hooksOff is the environment that switches off each listed hook. */
export function hooksOff(listed: string): Record<string, string> {
  const keys = listed.split("\0").filter(Boolean);
  const names = new Set(keys.map((key) => key.slice("hook.".length, key.lastIndexOf("."))));
  const first = Number(process.env.GIT_CONFIG_COUNT) || 0;
  // As variables, not `-c`, which would cut a name at its first `=`.
  const set = [...names].flatMap((name) => [
    [`hook.${name}.event`, ""],
    [`hook.${name}.enabled`, "false"],
  ]);
  const env: Record<string, string> = { GIT_CONFIG_COUNT: String(first + set.length) };
  set.forEach(([key, value], i) => {
    env[`GIT_CONFIG_KEY_${first + i}`] = key as string;
    env[`GIT_CONFIG_VALUE_${first + i}`] = value as string;
  });
  return env;
}
