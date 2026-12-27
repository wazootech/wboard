import { basename, delimiter, dirname, join } from "node:path";
import { runSync } from "@/core/proc/spawn.ts";
import { which } from "@/core/proc/which.ts";
import type { Step } from "@/commands/init-step.ts";
import { VERSION } from "@/mcp/protocol.ts";

// `npx` and `bunx` put a copy that does not stay first on PATH, and `bunx --bun` a `node` that is really Bun.
const TEMPORARY = /[\\/](node_modules[\\/]\.bin|bun-node[^\\/]*)[\\/]?$/;

/** lasting finds a program on PATH that is still there once this `npx` or `bunx` run has ended. */
export function lasting(program: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const path = Object.entries(env).find(([name]) => name.toUpperCase() === "PATH")?.[1] ?? "";
  const kept = path.split(delimiter).filter((dir) => !TEMPORARY.test(dir));
  return which(program, { PATH: kept.join(delimiter), PATHEXT: env.PATHEXT });
}

/** installer is the command that installs this version for good, with the package manager that started this run. */
export function installer(manager = process.env.npm_execpath ?? "", node = process.execPath): string[] | undefined {
  const name = `@wazootech/wboard@${VERSION}`;
  const program = basename(manager);
  if (program === "npm-cli.js") return [node, manager, "install", "-g", name];
  // The bun beside bunx: bunx itself would run a package called `add`.
  if (/^bunx?(\.exe)?$/.test(program)) {
    return [join(dirname(manager), program.replace("bunx", "bun")), "add", "-g", name];
  }
  return undefined;
}

/**
 * lastingCommand is what starts the installed `wboard`. The installed file asks for `node`, so with Bun alone, off
 * Windows, Bun has to be told to run it.
 */
const lastingCommand = (found: string): string[] =>
  process.platform === "win32" || lasting("node") ? ["wboard"] : ["bun", found];

/** current says whether the wboard at `found` knows `init`. One that does not refuses its options, even with --help. */
const current = (found: string): boolean => {
  const argv = lastingCommand(found).length > 1 ? ["bun", found] : [found];
  return runSync([...argv, "--help", "--hooks"]).code === 0;
};

/**
 * installStep makes sure a `wboard` new enough to read what init writes stays on PATH, and gives the command that
 * starts it from an agent's settings.
 */
export function installStep(): Step<string[]> {
  const had = lasting("wboard");
  if (had && current(had)) return { mark: "ok", text: `found ${had}`, value: lastingCommand(had) };
  const command = installer();
  if (!command) {
    const what = had ? `${had} is too old` : "wboard is not on your PATH";
    return { mark: "fix", text: `${what}; run \`npm install -g @wazootech/wboard\`` };
  }
  // The package manager can take a minute, and says nothing meanwhile.
  process.stderr.write("installing wboard...\n");
  const ran = runSync(command);
  if (ran.code !== 0) return { mark: "fix", text: `could not install wboard: ${ran.stderr || `exit ${ran.code}`}` };
  const found = lasting("wboard");
  if (!found) return { mark: "fix", text: "installed wboard, but its folder is not on your PATH; add it" };
  if (!current(found)) return { mark: "fix", text: `installed wboard, but an older one is first: remove ${found}` };
  return { mark: "done", text: `installed ${found}`, value: lastingCommand(found) };
}
