import { existsSync, readFileSync } from "node:fs";
import { win32 } from "node:path";
import { which } from "@/core/proc/which.ts";

/** ShimDeps lets tests replace the platform, the PATH lookup, and file access. */
export interface ShimDeps {
  platform: string;
  which: (command: string) => string | null;
  read: (path: string) => string;
  exists: (path: string) => boolean;
}

/** realShimDeps looks things up on this machine. */
export const realShimDeps: ShimDeps = {
  platform: process.platform,
  which: (command) => which(command),
  read: (path) => readFileSync(path, "utf8"),
  exists: existsSync,
};

// The last line of an npm `.cmd` shim runs `"%_prog%" "%dp0%\<script>.js" %*`.
const NPM_SHIM = /"%dp0%\\([^"%]+\.js)"\s+%\*/;

/**
 * resolveShim turns an npm `.cmd` shim on Windows, such as `codex`, into `node <script>`. Running the shim would go
 * through cmd.exe, which re-parses the arguments, so Bun refuses arguments with `"`, `&`, `%` or `^`. Any other
 * command, and every command off Windows, comes back unchanged.
 */
export function resolveShim(argv: string[], deps: ShimDeps = realShimDeps): string[] {
  const [program, ...rest] = argv;
  if (deps.platform !== "win32" || !program) return argv;
  const path = deps.which(program);
  if (!path || !/\.cmd$/i.test(path)) return argv;
  let script: string | undefined;
  try {
    script = NPM_SHIM.exec(deps.read(path))?.[1];
  } catch {
    return argv;
  }
  if (!script) return argv;
  const dir = win32.dirname(path);
  const node = win32.join(dir, "node.exe");
  return [deps.exists(node) ? node : "node", win32.join(dir, script), ...rest];
}
