import { afterEach, describe, expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { checkOptions, parseCommandLine, UsageError } from "@/cli/options.ts";
import { configPaths } from "@/config/load.ts";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");

/** runCli runs wboard with args and returns its exit code and output. */
function runCli(args: string[]) {
  const out = Bun.spawnSync([process.execPath, CLI, ...args], { stdout: "pipe", stderr: "pipe" });
  return { code: out.exitCode, stdout: out.stdout.toString(), stderr: out.stderr.toString() };
}

describe("help", () => {
  test("with no command goes to stderr and exits 2", () => {
    const { code, stdout, stderr } = runCli([]);
    expect(code).toBe(2);
    expect(stdout).toBe("");
    expect(stderr).toContain("Usage:");
  });
  test("--help goes to stdout and exits 0", () => {
    const { code, stdout, stderr } = runCli(["--help"]);
    expect(code).toBe(0);
    expect(stdout).toContain("Usage:");
    expect(stderr).toBe("");
  });
});

describe("activity flag", () => {
  test("--phase is still accepted as an alias, and says so", () => {
    const old = runCli(["update", "--phase", "coding", "acme/app#1"]);
    const now = runCli(["update", "--activity", "coding", "acme/app#1"]);
    expect(old.stderr).toContain("--phase is now --activity");
    expect(now.stderr).not.toContain("--phase");
  });
});

describe("options", () => {
  test("rejects an option the command does not take", () => {
    const { code, stdout, stderr } = runCli(["ls", "--note", "x"]);
    expect(code).toBe(2);
    expect(stdout).toBe("");
    expect(stderr).toBe("wboard ls: --note is not an option of ls\n");
  });
  test("rejects an unknown option with exit 2", () => {
    const { code, stderr } = runCli(["ls", "--nope"]);
    expect(code).toBe(2);
    expect(stderr).toStartWith("wboard: ");
  });
  test("accepts each command's own options, --config and --help", () => {
    expect(() => checkOptions("ls", ["json", "done", "watch", "interval", "config", "help"])).not.toThrow();
    expect(() => checkOptions("claim", ["note", "no-assign", "url", "session"])).not.toThrow();
    expect(() => checkOptions("attach", ["clear", "session"])).not.toThrow();
    expect(() => checkOptions("serve", ["port", "host", "org"])).not.toThrow();
  });
  test.each([
    ["release", "note"],
    ["update", "no-assign"],
    ["next", "watch"],
    ["web", "host"],
    ["hook", "json"],
  ])("%s rejects --%s", (command, name) => {
    expect(() => checkOptions(command, [name])).toThrow(UsageError);
    expect(() => checkOptions(command, [name])).toThrow(`wboard ${command}: --${name} is not an option of ${command}`);
  });
  test("lists only the options given, not defaults", () => {
    expect(parseCommandLine(["ls", "--json"]).given).toEqual(["json"]);
    expect(parseCommandLine(["next"]).given).toEqual([]);
  });
});

describe("WBOARD_CONFIG", () => {
  const saved = process.env.WBOARD_CONFIG;
  afterEach(() => {
    if (saved === undefined) delete process.env.WBOARD_CONFIG;
    else process.env.WBOARD_CONFIG = saved;
  });
  test("is used when --config is not given", () => {
    process.env.WBOARD_CONFIG = "elsewhere/board.yml";
    expect(configPaths()).toEqual([resolve("elsewhere/board.yml")]);
  });
  test("--config wins over it", () => {
    process.env.WBOARD_CONFIG = "elsewhere/board.yml";
    expect(configPaths("mine.yml")).toEqual([resolve("mine.yml")]);
  });
  test("the CLI reports the path it names", () => {
    const missing = resolve("no-such-dir/wboard.yml");
    const out = Bun.spawnSync([process.execPath, CLI, "ls"], {
      stderr: "pipe",
      env: { ...process.env, WBOARD_CONFIG: missing },
    });
    expect(out.exitCode).toBe(1);
    expect(out.stderr.toString()).toContain(`no config found; looked in ${missing}`);
  });
});
