/**
 * Installs the npm package into an empty project with Bun and runs `wboard` the way a stranger would.
 *
 *     bun scripts/check_package.ts                                # pack this checkout
 *     bun scripts/check_package.ts wazootech-wboard-0.1.1.tgz      # a packed file
 *     bun scripts/check_package.ts @wazootech/wboard@0.1.1         # from npm
 */
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const NAME = "@wazootech/wboard";

/** Result is how a command ended. */
interface Result {
  code: number;
  /** stdout alone, for output a script reads. */
  stdout: string;
  /** stdout and stderr, for error messages. */
  output: string;
}

function run(cwd: string, command: string[]): Result {
  const result = Bun.spawnSync(command, { cwd, stdout: "pipe", stderr: "pipe" });
  const stdout = result.stdout.toString();
  return { code: result.exitCode, stdout, output: stdout + result.stderr.toString() };
}

function succeed(cwd: string, command: string[]): Result {
  const result = run(cwd, command);
  if (result.code !== 0) throw new Error(`${command.join(" ")} exited ${result.code}\n${result.output}`);
  return result;
}

/** The file or registry version to install. Packs this checkout by default. */
function target(temp: string): string {
  const given = process.argv[2];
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

const temp = await mkdtemp(join(tmpdir(), "wboard-package-"));
try {
  const spec = target(temp);
  // A package.json first, so nothing installs into a parent folder.
  await writeFile(join(temp, "package.json"), '{"private":true}');
  succeed(temp, ["bun", "add", spec]);
  checkCommand(temp, ["bun", "node_modules/.bin/wboard"]);
  checkCommand(temp, ["bun", "x", "wboard"]);
  checkCommand(temp, ["bun", "node_modules/.bin/wb"]);
  const installed = join(temp, "node_modules", "@wazootech", "wboard");
  if (!existsSync(join(installed, "dist", "cli.js"))) throw new Error("the package has no dist/cli.js");
  if (existsSync(join(installed, "src"))) throw new Error("the package ships src/");
  checkCommand(temp, ["node", join(installed, "dist", "cli.js")]);
  console.log(`${NAME} installs and runs with Bun.`);
} finally {
  await rm(temp, { recursive: true, force: true });
}
