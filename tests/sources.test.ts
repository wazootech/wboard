import { afterAll, afterEach, expect, mock, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseConfig } from "@/config/parse.ts";
import type { Fetch } from "@/core/fetch.ts";
import { startPresenceServer } from "@/presence/server.ts";
import { handleSources, withSources } from "@/presence/sources.ts";
import { routeToOrg } from "@/worker/route.ts";
import { loadWorld } from "./fixtures/board-load.ts";

const YML = "sources:\n  - search: is:open\nfields:\n  status: Stage\nmodels:\n  allow: [secret-model]\n";
const verify = async (token: string) => (token === "t-ada" ? "ada" : undefined);
const local = (server: string, extra: object = {}) =>
  parseConfig({ org: "acme", server, ...extra }, { serverSources: true });
const answering = (status: number, body: unknown) => async () => Response.json(body, { status });
const dir = mkdtempSync(join(tmpdir(), "wboard-sources-"));
const github: Fetch = async (_url, init) =>
  new Headers(init?.headers).get("authorization") === "bearer t-ada"
    ? new Response(YML)
    : new Response("", { status: 401 });
// An org of its own: the file is kept for a minute per org, and other tests count the reads of theirs.
const server = await startPresenceServer({ org: "sourceco", hostname: "127.0.0.1", port: 0, verify, fetch: github });

afterEach(() => mock.restore());
afterAll(() => {
  server.stop();
  rmSync(dir, { recursive: true, force: true });
});

test("a config with no sources gets the org's, and its field names, from the server", async () => {
  const config = await withSources(local(server.url), "t-ada");
  expect(config.sources).toEqual([{ search: "is:open", limit: 200 }]);
  expect(config.fields).toEqual({ status: "Stage", priority: "Priority" });
  expect(config.server).toBe(server.url);
});

test("the server gives out nothing else in the file, and only to a member", async () => {
  const ask = (init: RequestInit) => fetch(`${server.url}/v1/sources`, init);
  const member = { headers: { authorization: "bearer t-ada" } };
  expect(Object.keys((await (await ask(member)).json()) as object)).toEqual(["sources", "fields"]);
  expect((await ask({ ...member, method: "POST" })).status).toBe(405);
  expect((await ask({})).status).toBe(401);
  expect((await ask({ headers: { authorization: "bearer t-eve" } })).status).toBe(401);
});

test("a config that names sources, or has no server, asks no one", async () => {
  const never: Fetch = () => Promise.reject(new Error("asked"));
  const own = local("http://p", { sources: [{ search: "mine" }] });
  expect(await withSources(own, "t", never)).toBe(own);
  const alone = parseConfig({ org: "acme", sources: [{ search: "mine" }] });
  expect(await withSources({ ...alone, sources: [] }, "t", never)).toMatchObject({ sources: [] });
});

test("a server without the route, and a refusal, say what to do", async () => {
  const old = withSources(local("http://old"), "t", answering(404, { error: "not found" }));
  expect(old).rejects.toThrow("http://old gives out no sources: check server: in wboard.yml, upgrade that server, or");
  const refused = withSources(local("http://p"), "t", answering(401, { error: "send a GitHub token" }));
  expect(refused).rejects.toThrow("no sources from http://p: HTTP 401 send a GitHub token");
  // A page of some other site is not a list of sources.
  expect(withSources(local("http://p"), "t", answering(200, []))).rejects.toThrow("list at least one source");
});

test("an org without a wboard.yml is told how to add one", async () => {
  const request = new Request("https://p.test/v1/sources", { headers: { authorization: "bearer t-ada" } });
  const missing = async () => new Response("", { status: 404 });
  const response = await handleSources(request, { org: "nofile", verify, fetch: missing });
  expect(response.status).toBe(502);
  expect(await response.text()).toContain("nofile/.github/wboard.yml does not exist yet");
});

test("the Worker serves the route from the org's object, to members only", async () => {
  const { object, gh } = await loadWorld("srcco", undefined);
  const ask = (token?: string) => {
    const headers: Record<string, string> = token ? { authorization: `bearer ${token}` } : {};
    const request = new Request("https://board.test/srcco/v1/sources", { headers });
    return routeToOrg(request, new Set(["srcco"]), (_org, inner) => object.fetch(inner));
  };
  expect((await ask()).status).toBe(401);
  expect(gh.calls).toEqual([]);
  expect(await (await ask("gho-srcco")).json()).toMatchObject({ sources: [{ project: 1 }] });
});

test("wboard ls and next work from a config with only org and server", async () => {
  const path = join(dir, "wboard.yml");
  writeFileSync(path, `org: acme\nserver: ${server.url}\n`);
  for (const command of ["ls", "next"]) {
    const argv = ["--preload", resolve("scripts/stub_github.mjs"), "src/cli.ts", command, "--config", path];
    const env = { ...process.env, GITHUB_TOKEN: "t-ada" };
    const ran = Bun.spawn([process.execPath, ...argv], { env, stdout: "pipe", stderr: "pipe" });
    const [out, err] = await Promise.all([new Response(ran.stdout).text(), new Response(ran.stderr).text()]);
    expect(err).toBe("");
    expect(out).toContain("acme/app#1");
  }
}, 30_000);
