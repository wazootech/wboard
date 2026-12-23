/**
 * startsProgram says whether a command starts `program` itself, by name or path. A wrapper is another command: wboard
 * cannot tell what it runs, and must not ask it anything.
 */
export function startsProgram(command: string[], program: string): boolean {
  const name = command[0]?.split(/[\\/]/).at(-1) ?? "";
  return name.toLowerCase().replace(/\.(exe|cmd)$/, "") === program;
}

/** setNames is the names of the variables that are set; an empty one counts as unset. Windows ignores their case. */
export function setNames(env: Record<string, string | undefined>, platform = process.platform): string[] {
  const names = Object.keys(env).filter((name) => env[name]);
  return platform === "win32" ? names.map((name) => name.toUpperCase()) : names;
}
