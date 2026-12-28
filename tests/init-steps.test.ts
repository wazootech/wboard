import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { parseConfig } from "@/config/parse.ts";
import { boardStep } from "@/commands/init-check.ts";
import { hooksStep, withHooks } from "@/commands/init-claude.ts";
import { configStep } from "@/commands/init-config.ts";
import { installer, lasting } from "@/commands/init-install.ts";

const root = mkdtempSync(join(tmpdir(), "wboard-steps-"));
const saved = process.env.CLAUDE_CONFIG_DIR;
let dir: string;
let settings: string;
beforeEach(() => {
  dir = mkdtempSync(join(root, "t-"));
  settings = join(dir, "settings.json");
  process.env.CLAUDE_CONFIG_DIR = dir;
});
afterEach(() => {
  if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = saved;
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const EVENTS = ["SessionStart", "UserPromptSubmit", "PostToolUse", "Stop", "SessionEnd"];

test("the hooks join the settings and hooks already there", () => {
  const theirs = { hooks: [{ type: "command", command: "lint" }] };
  const { settings: made, added } = withHooks(
    { model: "x", hooks: { Stop: [theirs], Other: [theirs] } },
    "wboard hook",
  );
  const ours = { hooks: [{ type: "command", command: "wboard hook" }] };
  expect(added).toEqual(EVENTS);
  expect(made).toEqual({
    model: "x",
    hooks: {
      Stop: [theirs, ours],
      Other: [theirs],
      SessionStart: [ours],
      UserPromptSubmit: [ours],
      PostToolUse: [{ matcher: "*", ...ours }],
      SessionEnd: [ours],
    },
  });
});

test.each(["wboard hook", "wb hook", 'bun "/home/a b/.bun/bin/wboard" hook', "C:\\npm\\wboard.cmd hook"])(
  "an event that already runs %s gets no second hook",
  (command) => {
    const { added } = withHooks({ hooks: { Stop: [{ hooks: [{ type: "command", command }] }] } }, "wboard hook");
    expect(added).toEqual(EVENTS.filter((event) => event !== "Stop"));
  },
);

test("hooks are added only on a yes, and the README's block is what is added", async () => {
  expect((await hooksStep(["wboard"], false, async () => "")).mark).toBe("skip");
  expect((await hooksStep(["wboard"], false, async () => "nay")).mark).toBe("skip");
  expect(existsSync(settings)).toBe(false);
  expect((await hooksStep(["wboard"], false, async () => "Yes")).mark).toBe("done");
  const readme = readFileSync("README.md", "utf8");
  const block = /```json\n(\{\n {2}"hooks"[\s\S]*?)```/.exec(readme)?.[1] ?? "";
  expect(JSON.parse(readFileSync(settings, "utf8"))).toEqual(JSON.parse(block));
});

test("a path in the hook's command is quoted", async () => {
  await hooksStep(["bun", "/home/a b/wboard"], true);
  expect(readFileSync(settings, "utf8")).toContain(JSON.stringify('bun "/home/a b/wboard" hook'));
});

test.each(['{"env": {"KEY": "s3cret"', "[]", '{"hooks": []}', '{"hooks": {"Stop": {}}}'])(
  "settings that read %s are left alone, and not quoted",
  async (text) => {
    writeFileSync(settings, text);
    const step = await hooksStep(["wboard"], true);
    expect(step.mark).toBe("fix");
    expect(step.text).not.toContain("s3cret");
    if (text.includes("env")) expect(step.text).toEndWith("it is not valid JSON");
    expect(readFileSync(settings, "utf8")).toBe(text);
  },
);

test("the board's address is asked for, and its org read from it", async () => {
  const config = join(dir, "new", "wboard.yml");
  const step = await configStep({ config }, async () => "https://board.test/acme/");
  expect(step).toMatchObject({ mark: "done", value: { org: "acme", server: "https://board.test/acme", sources: [] } });
  expect(readFileSync(config, "utf8")).toBe("org: acme\nserver: https://board.test/acme\n");
  // The same address with its slash is the same board.
  expect((await configStep({ config, server: "https://board.test/acme/" })).mark).toBe("ok");
  expect((await configStep({ config, org: "other" })).mark).toBe("fix");
});

test("a file that appears while the question is open is not overwritten", async () => {
  const config = join(dir, "wboard.yml");
  const ask = async () => (writeFileSync(config, "mine"), "https://board.test/acme");
  expect(configStep({ config }, ask)).rejects.toThrow("EEXIST");
  await configStep({ config }, ask).catch(() => {});
  expect(readFileSync(config, "utf8")).toBe("mine");
});

test("a token without the project scope is told how to get it", async () => {
  const server = "https://board.test/acme";
  spyOn(globalThis, "fetch").mockImplementation((async (url: string) => {
    if (url === `${server}/v1/whoami`) return Response.json({ login: "ada" });
    if (url === `${server}/v1/sources`) return Response.json({ sources: [{ project: 1 }] });
    return Response.json({ errors: [{ message: "requires one of the following scopes: ['read:project']" }] });
  }) as typeof fetch);
  const step = await boardStep(parseConfig({ org: "acme", server }, { serverSources: true }), "t");
  mock.restore();
  expect(step).toMatchObject({ mark: "fix", text: expect.stringContaining("run `gh auth refresh -s read:project`") });
});

test.each([
  ["http://127.0.0.1:4900", "does not end in an org; name it with --org"],
  ["acme", "is not a board's address"],
  ["ftp://board.test/acme", "server must be a URL"],
])("the address %s is refused, and nothing is written", async (server, message) => {
  const config = join(dir, "wboard.yml");
  expect(configStep({ config, server })).rejects.toThrow(message);
  expect(existsSync(config)).toBe(false);
});

test("wboard is installed by whichever of npx and bunx ran it", () => {
  const name = expect.stringMatching(/^@wazootech\/wboard@\d/);
  const npm = join("n", "npm-cli.js");
  expect(installer(npm, "node")).toEqual(["node", npm, "install", "-g", name]);
  expect(installer(join("b", "bunx.exe"))).toEqual([join("b", "bun.exe"), "add", "-g", name]);
  expect(installer(join("b", "bun"))).toEqual([join("b", "bun"), "add", "-g", name]);
  expect(installer(join("p", "pnpm.cjs"))).toBeUndefined();
  expect(installer("")).toBeUndefined();
});

test("programs from npx's and bunx's own folders do not last", () => {
  const folder = (...parts: string[]) => {
    const path = join(dir, ...parts);
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "tool.exe"), "", { mode: 0o755 });
    return path;
  };
  const temporary = [folder("_npx", "1", "node_modules", ".bin"), folder("bun-node-abc")];
  expect(lasting("tool.exe", { Path: temporary.join(delimiter) })).toBeNull();
  const real = folder("global");
  expect(lasting("tool.exe", { Path: [...temporary, real].join(delimiter) })).toBe(join(real, "tool.exe"));
});
