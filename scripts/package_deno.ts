/** How a Deno user installs and runs the package, and the fewest permissions each checked command needs. */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

const REGISTRY = resolve(import.meta.dirname, "package_registry.ts");

/** READ is what reading the board needs: `ls` and `web`. The home folder is where the config is looked for. */
export const READ = ["--allow-env", "--allow-read", "--allow-net", "--allow-sys=homedir"];

/** README_LS is the README's one-off `ls`, whose token may come from `gh`. */
export const README_LS = [...READ, "--allow-run=gh"];

/** ALL is what the README tells a user to allow: it covers every command. */
export const ALL = [
  "--allow-env",
  "--allow-read",
  "--allow-write",
  "--allow-net",
  "--allow-run",
  "--allow-sys=hostname,homedir",
];

/** NEEDS is what each command the check runs cannot do without; `--help` and the rest need the environment only. */
const NEEDS: Record<string, string[]> = {
  serve: ["--allow-env", "--allow-net=127.0.0.1"],
  ls: README_LS,
  web: READ,
  host: ALL,
  mcp: ALL,
  hook: ALL,
  claim: ALL,
};

/** permissions are the flags for one command line. --no-prompt makes a missing one fail instead of asking. */
export const permissions = (args: string[]): string[] => ["--no-prompt", ...(NEEDS[args[0] ?? ""] ?? ["--allow-env"])];

/** FRESH turns off Deno's one-day wait for new versions, which would hide the one just published. */
export const FRESH = "--minimum-dependency-age=0";

/** Source is where Deno gets the package: its specifier, and the process that serves a packed file. */
export interface Source {
  spec: string;
  registry?: ChildProcess;
}

/** source names a published version as it is, and serves a packed file through a registry of its own. */
export async function source(target: string): Promise<Source> {
  if (!existsSync(target)) return { spec: `npm:${target}` };
  const registry = spawn(process.execPath, [REGISTRY, target], { stdio: ["ignore", "pipe", "inherit"] });
  const line = await new Promise<string>((done, fail) => {
    registry.stdout?.once("data", (chunk) => done(String(chunk)));
    registry.once("exit", (code) => fail(new Error(`the registry exited ${code}`)));
  });
  const [url, version] = line.trim().split(" ");
  process.env.NPM_CONFIG_REGISTRY = url;
  return { spec: `npm:@wazootech/wboard@${version}`, registry };
}

/** globalInstalls are the commands that put `wboard` and `wb` in `root`, as the README gives them. */
export const globalInstalls = (root: string, spec: string): string[][] =>
  ["wboard", "wb"].map((name) => {
    const bin = name === "wboard" ? spec : `${spec}/${name}`;
    return ["deno", "install", "--global", FRESH, "--root", root, "--name", name, ...ALL, bin];
  });

/** isolate keeps Deno's cache in the check's own folder. */
export const isolate = (temp: string): void => void (process.env.DENO_DIR = join(temp, "deno-dir"));
