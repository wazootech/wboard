/** ALIASES maps a deprecated tool name to its current name. */
// TODO(#329): remove after one release
export const ALIASES: Readonly<Record<string, string>> = { wboard_sessions: "wboard_runs" };

/** aliasNote is the console line for one use of a deprecated name, or undefined when `name` is not an alias. */
export const aliasNote = (name: string): string | undefined =>
  Object.hasOwn(ALIASES, name) ? `wboard: alias ${name} used` : undefined;
