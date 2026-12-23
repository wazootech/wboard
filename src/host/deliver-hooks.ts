/**
 * Hooks that a repository's settings define (#399), which git 2.54 and later run whatever `core.hooksPath` says. The
 * person's own, from their global or system settings, stay on.
 */

/** HOOKS are the arguments that list every defined hook with the settings file it comes from. */
export const HOOKS = ["config", "-z", "--show-scope", "--name-only", "--get-regexp", "^hook\\..+\\.(command|event)$"];

/** hooksOff is the environment that switches off each listed hook the repository or a worktree has a say in. */
export function hooksOff(listed: string): Record<string, string> {
  const parts = listed.split("\0");
  const names = new Set<string>();
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [scope, key = ""] = [parts[i], parts[i + 1]];
    if (scope === "local" || scope === "worktree") names.add(key.slice("hook.".length, key.lastIndexOf(".")));
  }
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
