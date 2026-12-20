import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checkOptions, parseCommandLine, UsageError } from "@/cli/options.ts";
import { configPaths } from "@/config/load.ts";
import { startPresenceServer } from "@/presence/server.ts";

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
    expect(stdout).toContain("wb is short for wboard.");
  });
  test("package.json installs wb and wboard from the same file", async () => {
    const pkg = (await Bun.file(resolve(import.meta.dir, "../package.json")).json()) as { bin: Record<string, string> };
    expect(pkg.bin.wb).toBeDefined();
    expect(pkg.bin.wb).toBe(pkg.bin.wboard);
  });
});

const startOne = () =>
  startPresenceServer({
    org: "acme",
    hostname: "127.0.0.1",
    port: 0,
    verify: async (token) => (token === "t-ada" ? "ada" : undefined),
  });
const activityServer = await startOne();
const hostServer = await startOne();

describe("activity flag", () => {
  const server = activityServer;
  const dir = mkdtempSync(join(tmpdir(), "wboard-cli-"));
  const config = join(dir, "wboard.yml");
  writeFileSync(config, `org: acme\nserver: ${server.url}\nsources:\n  - search: is:open\n`);
  afterAll(() => {
    server.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  /** update runs `wboard update` against the test-owned server and config, as ada, then releases the task. */
  async function update(task: string, flags: string[]) {
    const env = { ...process.env, WBOARD_CONFIG: config, GITHUB_TOKEN: "t-ada", WBOARD_SESSION: "cli-test" };
    const spawn = (args: string[]) =>
      Bun.spawn([process.execPath, CLI, ...args], { env, stdout: "pipe", stderr: "pipe" });
    const proc = spawn(["update", ...flags, task]);
    const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    const code = await proc.exited;
    await spawn(["release", task]).exited;
    return { code, stdout, stderr };
  }

  test("--phase is still accepted as an alias, reports the activity, and says so", async () => {
    const old = await update("acme/app#1", ["--phase", "claimed"]);
    expect(old.code).toBe(0);
    expect(old.stdout).toBe("acme/app#1: claimed\n");
    expect(old.stderr).toContain("--phase is now --activity");
  });
  test("--activity reports the activity without a warning", async () => {
    const now = await update("acme/app#2", ["--activity", "claimed"]);
    expect(now.stdout).toBe("acme/app#2: claimed\n");
    expect(now.stderr).not.toContain("--phase");
  });
  test("update with neither flag defaults to coding", async () => {
    expect((await update("acme/app#3", [])).stdout).toBe("acme/app#3: coding\n");
  });
  test("an unknown activity names both flags", async () => {
    const bad = await update("acme/app#4", ["--phase", "bogus"]);
    expect(bad.code).toBe(1);
    expect(bad.stderr).toContain("(--activity, or the old --phase)");
  });
  test("--activity and --phase that disagree are refused", async () => {
    const both = await update("acme/app#5", ["--activity", "coding", "--phase", "claimed"]);
    expect(both.code).toBe(2);
    expect(both.stderr).toContain("give --activity or --phase, not both");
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

describe("host and runner", () => {
  const server = hostServer;
  const dir = mkdtempSync(join(tmpdir(), "wboard-host-"));
  afterAll(() => {
    server.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  /** start runs `wboard <command>` with a config using `key:` for the host section, and returns stdout up to "registered as". */
  async function start(command: string, key: string) {
    const config = join(dir, `${command}-${key}.yml`);
    const section = `${key}:\n  root: ${dir}\n  harnesses:\n    codex: [codex, "{prompt}"]\n`;
    writeFileSync(config, `org: acme\nserver: ${server.url}\nsources:\n  - search: is:open\n${section}`);
    const env = { ...process.env, WBOARD_CONFIG: config, GITHUB_TOKEN: "t-ada" };
    const proc = Bun.spawn([process.execPath, CLI, command], { env, stdout: "pipe", stderr: "pipe" });
    const reader = proc.stdout.getReader();
    let text = "";
    while (!text.includes("registered as")) {
      const { done, value } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
    proc.kill();
    await proc.exited;
    return text;
  }

  test("the old command and the old config key are each logged when used", async () => {
    const text = await start("runner", "runner");
    expect(text).toContain("registered as");
    expect(text).toContain("`wboard runner` is now `wboard host`");
    expect(text).toContain("the `runner:` section of wboard.yml is now `host:`");
  });
  test("host with host: logs no alias line", async () => {
    const text = await start("host", "host");
    expect(text).toContain("registered as");
    expect(text).not.toContain("alias used");
  });
  test("the old command is logged even when the config fails", () => {
    const out = Bun.spawnSync([process.execPath, CLI, "runner", "--config", join(dir, "missing.yml")], {
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(out.exitCode).toBe(1);
    expect(out.stdout.toString()).toContain("alias used: `wboard runner`");
  });
});
