/**
 * Installs the npm package into an empty project and runs `wboard` the way a stranger would, on Node or on Bun.
 *
 *     bun scripts/check_package.ts node                              # pack this checkout, install with npm
 *     bun scripts/check_package.ts bun wazootech-wboard-0.1.1.tgz    # a packed file, install with bun
 *     bun scripts/check_package.ts node @wazootech/wboard@0.1.1      # from npm
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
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
function installedBin(temp: string, name: string): string[] {
  const base = join(temp, "node_modules", ".bin", name);
  if (process.platform !== "win32") return [base];
  if (existsSync(`${base}.exe`)) return [`${base}.exe`];
  return ["cmd.exe", "/d", "/s", "/c", `${base}.cmd`];
}

/** `wboard --help` and `wb --help` as the installed shims run them, without the GitHub stub. */
function checkInstalled(temp: string, runtime: string): void {
  checkCommand(temp, runtime === "bun" ? ["bun", "x", "wboard"] : installedBin(temp, "wboard"));
  checkCommand(temp, installedBin(temp, "wb"));
}

/** The runtime's program, and how it is told to load the GitHub stub before `wboard` starts. */
function launcher(runtime: string, cli: string): Launcher {
  if (runtime === "bun") return { command: (args) => ["bun", "--preload", STUB, cli, ...args], env: {} };
  const env = { NODE_OPTIONS: `--import=${pathToFileURL(STUB).href}`, GITHUB_TOKEN: "stub-token" };
  return { command: (args) => [process.platform === "win32" ? "node.exe" : "node", cli, ...args], env };
}

const [first, second] = process.argv.slice(2);
const runtime = first === "node" || first === "bun" ? first : undefined;
if (!runtime) throw new Error("usage: check_package.ts node|bun [packed file or package@version]");

const temp = await mkdtemp(join(tmpdir(), "wboard-package-"));
try {
  const spec = target(second, temp);
  // A package.json first, so nothing installs into a parent folder.
  await writeFile(join(temp, "package.json"), '{"private":true}');
  succeed(temp, runtime === "bun" ? ["bun", "add", spec] : ["npm", "install", spec]);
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
  checkInstalled(temp, runtime);
  const how = launcher(runtime, cli);
  checkCommand(temp, how.command([]));
  await checkHost({ ...how, env: { ...how.env, GITHUB_TOKEN: "stub-token" } }, temp);
  console.log(`${NAME} installs and runs with ${runtime}.`);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
}
// Stopped children can keep their pipes open for a moment; do not wait for them.
process.exit();
