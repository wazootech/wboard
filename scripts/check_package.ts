/**
 * Installs the npm package into an empty project and runs `wboard` the way a stranger would, on Node, Bun or Deno.
 *
 *     bun scripts/check_package.ts node                              # pack this checkout, install with npm
 *     bun scripts/check_package.ts bun wazootech-wboard-0.1.1.tgz    # a packed file, install with bun
 *     bun scripts/check_package.ts node @wazootech/wboard@0.1.1      # from npm
 *     bun scripts/check_package.ts deno                              # served by a local registry, install with deno
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { FRESH, globalInstalls, isolate, permissions, source } from "./package_deno.ts";
import { checkHost, type Launcher } from "./package_host.ts";

const NAME = "@wazootech/wboard";
const STUB = resolve(import.meta.dirname, "stub_github.mjs");

/** Result is how a command ended. */
interface Result {
  code: number;
  /** stdout alone, for output a script reads. */
  stdout: string;
  /** stdout and stderr, for error messages. */
  output: string;
}

function run(cwd: string, command: string[]): Result {
  const [program, ...args] = command;
  const result = spawnSync(program ?? "", args, { cwd, encoding: "utf8", shell: false });
  const stdout = result.stdout ?? "";
  return { code: result.status ?? 1, stdout, output: stdout + (result.stderr ?? "") };
}

function succeed(cwd: string, command: string[]): Result {
  const result = run(cwd, command);
  if (result.code !== 0) throw new Error(`${command.join(" ")} exited ${result.code}\n${result.output}`);
  return result;
}

/** The file or registry version to install. Packs this checkout by default. */
function target(given: string | undefined, temp: string): string {
  if (given) return existsSync(given) ? resolve(given) : given;
  const packed = succeed(process.cwd(), ["npm", "pack", "--pack-destination", temp]).stdout;
  return join(temp, packed.trim().split("\n").at(-1) ?? "");
}

/** `wboard --help` answers, and an unknown command fails. */
function checkCommand(cwd: string, command: string[]): void {
  const help = succeed(cwd, [...command, "--help"]).output;
  if (!help.includes("wboard")) throw new Error(`${command.join(" ")} --help printed no usage:\n${help}`);
  const unknown = run(cwd, [...command, "no-such-command"]);
  if (unknown.code === 0) throw new Error(`${command.join(" ")} hid an unknown command`);
  console.log(`ok: ${command.join(" ")}`);
}

/** The command that starts an installed bin file, which on Windows may be a `.cmd` that only cmd.exe can run. */
function installedBin(folder: string, name: string): string[] {
  const base = join(folder, name);
  if (process.platform !== "win32") return [base];
  if (existsSync(`${base}.exe`)) return [`${base}.exe`];
  return ["cmd.exe", "/d", "/s", "/c", `${base}.cmd`];
}

/** `wboard --help` and `wb --help` as the installed shims run them, without the GitHub stub. */
function checkInstalled(temp: string, runtime: string, spec: string): void {
  if (runtime === "deno") {
    const root = join(temp, "global");
    for (const install of globalInstalls(root, spec)) succeed(temp, install);
    for (const name of ["wboard", "wb"]) checkCommand(temp, installedBin(join(root, "bin"), name));
    return;
  }
  const bins = join(temp, "node_modules", ".bin");
  checkCommand(temp, runtime === "bun" ? ["bun", "x", "wboard"] : installedBin(bins, "wboard"));
  checkCommand(temp, installedBin(bins, "wb"));
}

/** The runtime's program, and how it is told to load the GitHub stub before `wboard` starts. */
function launcher(runtime: string, cli: string, spec: string): Launcher {
  if (runtime === "deno") {
    const command = (args: string[]) => ["deno", "run", FRESH, ...permissions(args), "--preload", STUB, spec, ...args];
    return { command, env: {} };
  }
  if (runtime === "bun") return { command: (args) => ["bun", "--preload", STUB, cli, ...args], env: {} };
  const env = { NODE_OPTIONS: `--import=${pathToFileURL(STUB).href}`, GITHUB_TOKEN: "stub-token" };
  // Node's own path, not a version manager's shim, which needs the real home folder.
  const node = succeed(process.cwd(), ["node", "-p", "process.execPath"]).stdout.trim();
  return { command: (args) => [node, cli, ...args], env };
}

const [first, second] = process.argv.slice(2);
const runtime = first === "node" || first === "bun" || first === "deno" ? first : undefined;
if (!runtime) throw new Error("usage: check_package.ts node|bun|deno [packed file or package@version]");

const temp = await mkdtemp(join(tmpdir(), "wboard-package-"));
let registry: { kill: () => void } | undefined;
try {
  let spec = target(second, temp);
  // A package.json first, so nothing installs into a parent folder.
  await writeFile(join(temp, "package.json"), '{"private":true}');
  if (runtime === "deno") {
    isolate(temp);
    ({ spec, registry } = await source(spec));
    succeed(temp, ["deno", "add", FRESH, spec]);
  } else succeed(temp, runtime === "bun" ? ["bun", "add", spec] : ["npm", "install", spec]);
  const installed = join(temp, "node_modules", "@wazootech", "wboard");
  const cli = join(installed, "dist", "cli.js");
  if (!existsSync(cli)) throw new Error("the package has no dist/cli.js");
  if (existsSync(join(installed, "src"))) throw new Error("the package ships src/");
  const { bin } = JSON.parse(await readFile(join(installed, "package.json"), "utf8")) as {
    bin: Record<string, string>;
  };
  for (const name of ["wboard", "wb"]) {
    if (bin[name] !== "dist/cli.js") throw new Error(`bin ${name} is ${bin[name]}, not dist/cli.js`);
  }
  checkInstalled(temp, runtime, spec);
  const how = launcher(runtime, cli, spec);
  checkCommand(temp, how.command([]));
  await checkHost({ ...how, env: { ...how.env, GITHUB_TOKEN: "stub-token" } }, temp);
  console.log(`${NAME} installs and runs with ${runtime}.`);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  registry?.kill();
  await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
}
// Stopped children can keep their pipes open for a moment; do not wait for them.
process.exit();
