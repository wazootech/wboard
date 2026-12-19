import { lstatSync, statSync } from "node:fs";
import { posix, win32 } from "node:path";

/** WhichOptions lets tests replace the platform and the file check. */
export interface WhichOptions {
  platform?: string;
  isFile?: (path: string) => boolean;
}

/**
 * isAlias reports whether a path that cannot be stat-ed is a Windows app execution alias, such as `wt.exe`: a reparse
 * point that `statSync` refuses with EACCES but `lstatSync` sees. Any entry that is not a directory counts.
 */
export function isAlias(
  path: string,
  platform: string = process.platform,
  lstat: (path: string) => { isDirectory(): boolean } = lstatSync,
): boolean {
  if (platform !== "win32") return false;
  try {
    return !lstat(path).isDirectory();
  } catch {
    return false;
  }
}

const fileExists = (path: string): boolean => {
  try {
    return statSync(path).isFile();
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EACCES" && isAlias(path);
  }
};

/** candidateNames lists the file names to try for a command: on Windows, each PATHEXT extension too. */
function candidateNames(command: string, windows: boolean, pathext: string): string[] {
  if (!windows) return [command];
  const exts = pathext.split(";").filter((ext) => ext !== "");
  const withExts = exts.map((ext) => command + ext);
  return /\.[^\\/.]+$/.test(command) ? [command, ...withExts] : withExts;
}

/**
 * which finds a command on PATH and returns its full path, or null. A command with a directory part is checked as
 * given. On Windows each PATHEXT extension is tried too, and the current directory is not searched.
 */
export function which(
  command: string,
  env: Record<string, string | undefined> = process.env,
  options: WhichOptions = {},
): string | null {
  const windows = (options.platform ?? process.platform) === "win32";
  const isFile = options.isFile ?? fileExists;
  const find = (name: string): string | undefined =>
    env[Object.keys(env).find((key) => key.toUpperCase() === name) ?? name];
  const names = candidateNames(command, windows, find("PATHEXT") ?? ".COM;.EXE;.BAT;.CMD");
  if (/[\\/]/.test(command)) return names.find(isFile) ?? null;
  const joinPath = windows ? win32.join : posix.join;
  for (const dir of (find("PATH") ?? "").split(windows ? ";" : ":")) {
    if (dir === "") continue;
    for (const name of names) {
      const candidate = joinPath(dir, name);
      if (isFile(candidate)) return candidate;
    }
  }
  return null;
}
