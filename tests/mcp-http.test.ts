import { expect, spyOn, test } from "bun:test";
import { TaskCache } from "@/core/task-cache.ts";
import type { Fetch } from "@/core/fetch.ts";
import { deriveKey, importKey } from "@/hosted/crypto.ts";
import { type McpDeps, serveMcp } from "@/hosted/mcp.ts";
import { readSession } from "@/hosted/mcp-tools.ts";
import { type McpGrant, mintToken, openToken } from "@/hosted/mcp-tokens.ts";
import type { OAuthApp } from "@/hosted/oauth.ts";
import { wellKnown } from "@/hosted/well-known.ts";
import { githubVerifier } from "@/presence/auth.ts";
import { handlePresence } from "@/presence/router.ts";
import { RunnerRegistry } from "@/presence/runners.ts";
import { PresenceStore } from "@/presence/store.ts";
import { answerTasks } from "@/worker/board-object.ts";
import type { PresenceStub } from "@/worker/route.ts";

// The org differs from other test files, so this file never fills their module-level board config cache.
const LOGINS: Record<string, string> = { "t-ada": "ada", "t-bob": "bob", "t-eve": "eve" };
const MEMBERS = new Set(["ada", "bob"]);
let now = 1_000_000;

/** fakeGitHub answers the membership check, the org's wboard.yml, and an empty task search. */
const fakeGitHub: Fetch = async (input, init) => {
  const url = new URL(input);
  const token = /^bearer (\S+)$/i.exec(new Headers(init.headers).get("authorization") ?? "")?.[1] ?? "";
  if (url.pathname === "/user")
    return LOGINS[token] ? Response.json({ login: LOGINS[token], id: 1 }) : new Response(null, { status: 401 });
  const member = /^\/orgs\/mcpco\/members\/(.+)$/.exec(url.pathname)?.[1];
  if (member) return new Response(null, { status: MEMBERS.has(member) ? 204 : 404 });
  if (url.pathname === "/repos/mcpco/.github/contents/wboard.yml")
    return new Response("sources:\n  - search: org:mcpco\n");
  if (url.pathname === "/graphql") return Response.json({ data: { search: { nodes: [], pageInfo: {} } } });
  return new Response("unexpected", { status: 500 });
};

const secret = "cd".repeat(32);
const app: OAuthApp = {
  clientId: "Iv1.test",
  clientSecret: "shh",
  key: (await importKey(secret))!,
  vaultKey: (await deriveKey(secret, "wboard credentials"))!,
  mcpKey: (await deriveKey(secret, "wboard mcp"))!,
  sessionKey: (await deriveKey(secret, "wboard session token"))!,
  listKey: (await deriveKey(secret, "wboard backfill list"))!,
};

// A real presence router, so the login on each record is the one GitHub names for the token.
const store = new PresenceStore(() => now);
const presenceStub: PresenceStub = {
  fetch: (request) =>
    handlePresence(request, {
      store,
      runners: new RunnerRegistry(),
      verify: githubVerifier("mcpco", fakeGitHub, () => now),
      broadcast: () => {},
    }),
};
const boards = (): PresenceStub => {
  const cache = new TaskCache({ now: () => now, load: () => undefined, save() {}, background() {}, warn() {} });
  return { fetch: (request) => answerTasks(request, cache, fakeGitHub) };
};
const verify = githubVerifier("mcpco", fakeGitHub, () => now);
const deps: McpDeps = {
  app,
  verifier: () => verify,
  presence: () => presenceStub,
  boards,
  fetch: fakeGitHub,
  now: () => now,
};
const H = "https://board.test";
const grant = (login: string, accessToken: string, org = "mcpco"): McpGrant => ({ login, userId: 1, org, accessToken });
const tokenFor = async (value: McpGrant, kind: "access" | "refresh" = "access") =>
  (await mintToken(app.mcpKey, kind, now, { grant: value, client: "wbc_test" })).token;

let id = 0;
function call(token: string | undefined, body: object, session?: string): Promise<Response> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  if (session) headers["mcp-session-id"] = session;
  const request = new Request(`${H}/mcpco/mcp`, { method: "POST", headers, body: JSON.stringify(body) });
  return serveMcp("mcpco", request, deps);
}
const tool = (token: string, name: string, args: object, session?: string) =>
  call(token, { jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } }, session);
const text = async (response: Response) =>
  ((await response.json()) as { result: { content: { text: string }[] } }).result.content[0]?.text;

test("an unauthenticated request gets the OAuth challenge pointing at the resource metadata", async () => {
  const response = await call(undefined, { jsonrpc: "2.0", id: 1, method: "initialize" });
  expect(response.status).toBe(401);
  const meta = `${H}/.well-known/oauth-protected-resource/mcpco/mcp`;
  expect(response.headers.get("www-authenticate")).toBe(`Bearer resource_metadata="${meta}"`);
  const doc = await wellKnown(new Request(meta), new Set(["mcpco"])).json();
  expect(doc).toMatchObject({ resource: `${H}/mcpco/mcp`, authorization_servers: [H] });
  expect(wellKnown(new Request(`${H}/.well-known/oauth-protected-resource/other/mcp`), new Set(["mcpco"])).status).toBe(
    404,
  );
});

test("an authorized member initializes, lists the shared tools, and claims as themselves", async () => {
  const token = await tokenFor(grant("ada", "t-ada"));
  const init = await call(token, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-06-18", clientInfo: { name: "claude-code" } },
  });
  expect(init.status).toBe(200);
  const session = init.headers.get("mcp-session-id") ?? "";
  expect(readSession(session).names).toEqual({ harness: "claude-code", agent: "claude" });
  const note = await call(token, { jsonrpc: "2.0", method: "notifications/initialized" }, session);
  expect(note.status).toBe(202);
  const list = (await (await call(token, { jsonrpc: "2.0", id: 2, method: "tools/list" }, session)).json()) as {
    result: { tools: { name: string }[] };
  };
  expect(list.result.tools.map((item) => item.name)).toEqual([
    "wboard_next",
    "wboard_claim",
    "wboard_update",
    "wboard_release",
    "wboard_runs",
    "wboard_sessions",
    "wboard_delegation",
    "wboard_send",
    "wboard_inbox",
    "wboard_ack",
  ]);
  // An extra login argument is ignored: presence records whoever GitHub says the token belongs to.
  expect(await text(await tool(token, "wboard_claim", { task: "mcpco/app#1", login: "bob" }, session))).toBe(
    "claimed mcpco/app#1",
  );
  expect(store.list()[0]).toMatchObject({ login: "ada", harness: "claude-code", agent: "claude", session });
  expect(await text(await tool(token, "wboard_next", { limit: 3 }, session))).toContain("Nothing to suggest");
  expect(await text(await tool(token, "wboard_update", { task: "mcpco/app#1", note: "coding" }, session))).toBe(
    "mcpco/app#1: coding - coding",
  );
  // The old name still reports activity.
  expect(
    await text(await tool(token, "wboard_update", { task: "mcpco/app#1", note: "old", phase: "claimed" }, session)),
  ).toBe("mcpco/app#1: claimed - old");
  const bob = await tokenFor(grant("bob", "t-bob"));
  const stolen = await tool(bob, "wboard_release", { task: "mcpco/app#1" });
  expect(((await stolen.json()) as { result: { isError?: boolean } }).result.isError).toBe(true);
  expect(await text(await tool(token, "wboard_release", { task: "mcpco/app#1" }, session))).toBe(
    "released mcpco/app#1",
  );
  expect(store.list()).toEqual([]);
});

test("a token cannot act as another person, another org, or past its life", async () => {
  const body = { jsonrpc: "2.0", id: 1, method: "tools/list" };
  // A token whose GitHub grant belongs to ada but names bob is refused.
  expect((await call(await tokenFor(grant("bob", "t-ada")), body)).status).toBe(403);
  const other = await call(await tokenFor(grant("ada", "t-ada", "other")), body);
  expect([other.status, other.headers.get("www-authenticate")]).toEqual([
    401,
    `Bearer resource_metadata="${H}/.well-known/oauth-protected-resource/mcpco/mcp", error="invalid_token"`,
  ]);
  expect((await call(await tokenFor(grant("ada", "t-ada"), "refresh"), body)).status).toBe(401);
  expect((await call("wbm_forged", body)).status).toBe(401);
  const token = await tokenFor(grant("ada", "t-ada"));
  expect(await openToken(app.mcpKey, "access", token, now)).toBeDefined();
  now += 61 * 60_000;
  expect((await call(token, body)).status).toBe(401);
});

test("a non-member is refused, and leaving the org cuts access", async () => {
  const body = { jsonrpc: "2.0", id: 1, method: "tools/list" };
  expect((await call(await tokenFor(grant("eve", "t-eve")), body)).status).toBe(403);
  const token = await tokenFor(grant("bob", "t-bob"));
  expect((await call(token, body)).status).toBe(200);
  MEMBERS.delete("bob");
  // The membership check is cached for five minutes, then the same token stops working.
  now += 5 * 60_000 + 1;
  expect((await call(token, body)).status).toBe(403);
  MEMBERS.add("bob");
});

test("a failed tool call answers in wboard's words, not a service's", async () => {
  const boards = () => ({ fetch: () => Promise.reject(new Error("SQLITE_ERROR at org_123")) });
  const body = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "wboard_next", arguments: {} } };
  const headers = {
    "content-type": "application/json",
    authorization: `Bearer ${await tokenFor(grant("ada", "t-ada"))}`,
  };
  const request = new Request(`${H}/mcpco/mcp`, { method: "POST", headers, body: JSON.stringify(body) });
  const logged = spyOn(console, "error").mockImplementation(() => {});
  const said = await text(await serveMcp("mcpco", request, { ...deps, boards }));
  logged.mockRestore();
  expect(said).toContain("wboard hit an internal error");
});
