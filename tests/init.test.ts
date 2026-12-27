import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { startPresenceServer } from "@/presence/server.ts";
import { initHome } from "./fixtures/init-home.ts";

const server = await startPresenceServer({
  // An org of its own: its file is kept for a minute, and other tests count the reads of theirs.
  org: "initco",
  hostname: "127.0.0.1",
  port: 0,
  verify: async (token) => (token === "t-ada" ? "ada" : undefined),
  fetch: async () => new Response("sources:\n  - search: is:open\n"),
});
afterAll(() => server.stop());

let it: ReturnType<typeof initHome>;
beforeEach(() => void (it = initHome()));
afterEach(() => it.remove());

const JOIN = ["--server", server.url, "--org", "acme"];
const marks = (out: string) =>
  out
    .split("\n\n")[0]!
    .split("\n")
    .map((line) => line.split(" ")[0]);
const put = (path: string, text: string) => (mkdirSync(dirname(path), { recursive: true }), writeFileSync(path, text));

test("sets up an empty computer, and a second run changes nothing", async () => {
  it.claude();
  const first = await it.run([...JOIN, "--hooks"], it.npm());
  expect(first).toMatchObject({ code: 0, err: "installing wboard...\n" });
  expect(marks(first.out)).toEqual(["done", "ok", "ok", "done", "done", "done"]);
  expect(first.out).toContain(`${server.url} knows you as ada`);
  expect(it.read(it.config)).toBe(`org: acme\nserver: ${server.url}\n`);
  expect(it.read(`${it.bin}/npm.log`)).toMatch(/^install -g @wazootech\/wboard@\d/);
  // There is no `node` on this PATH, so off Windows Bun is told to run wboard.
  const start = process.platform === "win32" ? "wboard" : `bun ${it.bin}/wboard`;
  expect(it.log()).toEqual(["mcp get wboard", `mcp add --scope user wboard -- ${start} mcp`]);

  const [settings, before] = [it.read(it.settings), it.read(it.config)];
  const second = await it.run(["--hooks"], it.npm());
  expect(second.code).toBe(0);
  expect(marks(second.out)).toEqual(["ok", "ok", "ok", "ok", "ok", "ok"]);
  expect([it.read(it.settings), it.read(it.config)]).toEqual([settings, before]);
  expect(it.log().filter((line) => line.startsWith("mcp add"))).toHaveLength(1);
}, 60_000);

test("without a terminal it asks nothing: an address is needed, and hooks are only offered", async () => {
  it.claude();
  it.wboard();
  const bare = await it.run();
  expect(bare).toEqual({ code: 2, out: "", err: "wboard init: name your board with --server https://<host>/<org>\n" });
  expect(existsSync(it.config)).toBe(false);
  const ran = await it.run(JOIN);
  expect(ran.code).toBe(0);
  expect(ran.out).toContain("skip  no hooks added; `wboard init --hooks` adds them");
  expect(existsSync(it.settings)).toBe(false);
}, 60_000);

test("a computer without Claude Code still gets a working command line", async () => {
  it.wboard();
  const { code, out } = await it.run([...JOIN, "--hooks"]);
  expect(code).toBe(0);
  expect(marks(out)).toEqual(["done", "ok", "ok", "ok", "skip"]);
  expect(existsSync(it.settings)).toBe(false);
}, 60_000);

test("an existing wboard.yml is never overwritten, and a different board or a broken file is named", async () => {
  it.wboard();
  const mine = `# mine\norg: acme\nserver: ${server.url}\nsources:\n  - search: is:open\n`;
  put(it.config, mine);
  expect((await it.run(JOIN)).code).toBe(0);
  const other = await it.run(["--server", "https://other.test/umbrella"]);
  expect(other.code).toBe(1);
  expect(other.out).toContain(`is for acme at ${server.url}; it was not changed`);
  expect(it.read(it.config)).toBe(mine);
  put(it.config, "org: acme\n");
  expect((await it.run(JOIN)).out).toContain("fix   wboard.yml: list at least one source");
  put(it.config, "org: acme\nsources:\n  - search: is:open\n");
  expect((await it.run(JOIN)).out).toContain("has no server:");
}, 60_000);

test("says what is broken, does the rest, and exits 1", async () => {
  it.claude();
  it.refuse();
  it.wboard();
  const { code, out } = await it.run(JOIN, { GITHUB_TOKEN: "t-eve" });
  expect(code).toBe(1);
  expect(out).toMatch(/fix {3}could not read the board at .*HTTP 401 send a GitHub token of an org member/);
  expect(out).toContain("fix   Claude Code did not add the MCP server: claude says no");
  expect(out).toContain("Fix each line marked fix");
  const none = await it.run(JOIN, { GITHUB_TOKEN: "", GH_TOKEN: "" });
  expect(none.out).toContain("fix   gh is not installed; get it from https://cli.github.com");
}, 60_000);

test("a wboard from before init is upgraded, since it cannot read this wboard.yml", async () => {
  it.wboard(true);
  const { code, out } = await it.run(JOIN);
  expect(code).toBe(1);
  expect(out).toMatch(/fix {3}.*wboard.* is too old; run `npm install -g @wazootech\/wboard`/);
  const upgraded = await it.run(JOIN, it.npm());
  expect(upgraded).toMatchObject({ code: 0, out: expect.stringMatching(/done {2}installed .*wboard/) });
}, 60_000);

test("an older wboard that comes first on PATH is named", async () => {
  it.wboard(true);
  const npm = join(it.home, "npm-cli.js");
  writeFileSync(npm, "");
  const { out } = await it.run(JOIN, { npm_execpath: npm });
  expect(out).toContain("fix   installed wboard, but an older one is first: remove");
}, 60_000);

test("a copy that npx brought does not count as installed", async () => {
  const broken = join(it.home, "npm-cli.js");
  writeFileSync(broken, "console.error('no network'); process.exit(3)");
  const failed = await it.run(JOIN, { npm_execpath: broken });
  expect(failed.out).toContain("fix   could not install wboard: no network");
  const { code, out } = await it.run(JOIN);
  expect(code).toBe(1);
  expect(out).toContain("fix   wboard is not on your PATH; run `npm install -g @wazootech/wboard`");
}, 60_000);
