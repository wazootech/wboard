import { expect, test } from "bun:test";
import { safeNext, handleAuth, type AuthDeps } from "@/hosted/auth-routes.ts";
import { deriveKey, importKey, seal, unseal } from "@/hosted/crypto.ts";
import { dashboard, type DashboardDeps } from "@/hosted/dashboard.ts";
import type { OAuthApp } from "@/hosted/oauth.ts";
import { githubVerifier } from "@/presence/auth.ts";
import type { Fetch } from "@/core/fetch.ts";
import { TaskCache } from "@/core/task-cache.ts";
import { answerTasks } from "@/worker/board-object.ts";
import { ORG_HEADER, routeToOrg, type Hosted, type PresenceStub } from "@/worker/route.ts";
import { BINDINGS_PATH, handleBindings } from "@/worker/bindings.ts";
import { SESSION_HEADER } from "@/presence/messages.ts";
import { memoryKv } from "./fixtures/memory-kv.ts";

const LOGINS: Record<string, string> = { "t-ada": "ada", "t-ada2": "ada", "t-eve": "eve", "t-anon": "ada" };
const GRANTS: Record<string, [string, string]> = {
  "code=good": ["t-ada", "r1"],
  "code=eve": ["t-eve", "r9"],
  "code=anon": ["t-anon", "r8"],
};
const BOARD_YML = "sources:\n  - search: org:acme is:open\n";
let now = 1_000_000;
let seen: string[] = [];

/** fakeGitHub answers the OAuth token endpoint and the REST and GraphQL calls the hosted board makes. */
const fakeGitHub: Fetch = async (input, init) => {
  const url = new URL(input);
  const token = /^bearer (\S+)$/i.exec(new Headers(init.headers).get("authorization") ?? "")?.[1] ?? "";
  seen.push(`${url.pathname} ${token}`);
  if (url.pathname === "/login/oauth/access_token") {
    const body = new URLSearchParams(String(init.body));
    const key = body.get("refresh_token") === "r1" ? "refresh" : `code=${body.get("code")}`;
    const grant = key === "refresh" ? ["t-ada2", "r2"] : GRANTS[key];
    if (!grant || body.get("client_secret") !== "shh") return Response.json({ error: "bad_verification_code" });
    return Response.json({ access_token: grant[0], refresh_token: grant[1], expires_in: 28_800 });
  }
  if (url.pathname === "/user")
    return LOGINS[token]
      ? Response.json({ login: LOGINS[token], id: token === "t-anon" ? null : 42 })
      : new Response(null, { status: 401 });
  if (url.pathname.startsWith("/orgs/acme/members/"))
    return new Response(null, { status: url.pathname.endsWith("/ada") ? 204 : 404 });
  if (url.pathname === "/repos/acme/.github/contents/wboard.yml") return new Response(BOARD_YML);
  if (url.pathname === "/graphql")
    return Response.json({ data: { search: { nodes: [], pageInfo: { hasNextPage: false } } } });
  return new Response("unexpected", { status: 500 });
};

const kv = memoryKv();

/** presence stands in for acme's PresenceObject and records what reached it. */
const presence = {
  calls: [] as string[],
  messages: [] as object[],
  async fetch(request: Request) {
    const url = new URL(request.url);
    this.calls.push(
      `${request.method} ${url.pathname} ${request.headers.get(ORG_HEADER)} ${request.headers.get("authorization")}`,
    );
    if (url.pathname === "/v1/presence") return Response.json([]);
    if (url.pathname === "/v1/runners")
      return Response.json([{ id: "r-1", login: "ada", machine: "m", harnesses: ["codex"] }]);
    if (url.pathname === "/v1/start") return new Response(null, { status: 202 });
    if (url.pathname === "/v1/messages") {
      const sent = { session: request.headers.get(SESSION_HEADER), ...((await request.json()) as object) };
      this.messages.push(sent);
      return Response.json({ id: "msg_1", ...sent }, { status: 201 });
    }
    if (url.pathname.startsWith(BINDINGS_PATH)) return handleBindings(request, kv);
    return new Response(null, { status: 404 });
  },
};

const app: OAuthApp = {
  clientId: "Iv1.test",
  clientSecret: "shh",
  key: (await importKey("ab".repeat(32)))!,
  vaultKey: (await deriveKey("ab".repeat(32), "wboard credentials"))!,
  mcpKey: (await deriveKey("ab".repeat(32), "wboard mcp"))!,
  sessionKey: (await deriveKey("ab".repeat(32), "wboard session token"))!,
  listKey: (await deriveKey("ab".repeat(32), "wboard backfill list"))!,
};
const verifier = () => githubVerifier("acme", fakeGitHub, () => now);
const authDeps: AuthDeps = {
  app,
  orgs: new Set(["acme"]),
  verifier,
  fetch: fakeGitHub,
  now: () => now,
  spendCode: async () => true,
};
/** boards stands in for each person's BoardObject: an in-memory cache reading the fake GitHub. */
const boards = (_org: string, _login: string): PresenceStub => {
  const cache = new TaskCache({ now: () => now, load: () => undefined, save() {}, background() {}, warn() {} });
  return { fetch: (request) => answerTasks(request, cache, fakeGitHub) };
};
const dashDeps: DashboardDeps = { app, verifier, presence: () => presence, boards, fetch: fakeGitHub, now: () => now };
const H = "https://board.test";
const cookieOf = (response: Response, name: string) =>
  response.headers
    .getSetCookie()
    .find((cookie) => cookie.startsWith(`${name}=`))
    ?.split(";")[0] ?? "";

async function signIn(code = "good"): Promise<Response> {
  const login = await handleAuth(new Request(`${H}/auth/login?org=acme&next=/acme/`), authDeps);
  const state = new URL(login.headers.get("location")!).searchParams.get("state");
  const cookie = cookieOf(login, "__Host-wboard_oauth");
  return handleAuth(new Request(`${H}/auth/callback?code=${code}&state=${state}`, { headers: { cookie } }), authDeps);
}

test("seal and unseal round-trip, and a changed or foreign cookie reads as nothing", async () => {
  const sealed = await seal(app.key, { a: 1 });
  expect(await unseal(app.key, sealed)).toEqual({ a: 1 });
  expect(await unseal(app.key, sealed.slice(0, -2) + "AA")).toBeUndefined();
  expect(await unseal((await importKey(btoa("x".repeat(32))))!, sealed)).toBeUndefined();
  expect(await importKey("too short")).toBeUndefined();
});

test("safeNext keeps paths on this host only", () => {
  expect(safeNext("/acme/api/board", "acme")).toBe("/acme/api/board");
  for (const bad of ["//evil.test", "/\\evil.test", "https://evil.test", "/a b", null])
    expect(safeNext(bad, "acme")).toBe("/acme/");
});

test("login sends the browser to GitHub with a state that the callback checks", async () => {
  const login = await handleAuth(new Request(`${H}/auth/login?org=acme&next=//evil`), authDeps);
  const target = new URL(login.headers.get("location")!);
  expect(target.origin + target.pathname).toBe("https://github.com/login/oauth/authorize");
  expect(target.searchParams.get("redirect_uri")).toBe(`${H}/auth/callback`);
  expect(login.headers.get("set-cookie")).toContain("HttpOnly; SameSite=Lax; Secure");
  const forged = new Request(`${H}/auth/callback?code=good&state=nope`, {
    headers: { cookie: cookieOf(login, "__Host-wboard_oauth") },
  });
  expect((await handleAuth(forged, authDeps)).status).toBe(400);
  expect((await handleAuth(new Request(`${H}/auth/login?org=other`), authDeps)).status).toBe(404);
});

test("a member gets a session cookie; a non-member gets a 403 and no session", async () => {
  const ok = await signIn();
  expect(ok.status).toBe(302);
  expect(ok.headers.get("location")).toBe("/acme/");
  const session = cookieOf(ok, "__Host-wboard_session");
  expect(session).not.toContain("t-ada");
  const eve = await signIn("eve");
  expect(eve.status).toBe(403);
  expect(cookieOf(eve, "__Host-wboard_session")).toBe("");
  expect((await signIn("bad")).status).toBe(502);
  const out = await handleAuth(new Request(`${H}/auth/logout`, { headers: { cookie: session } }), authDeps);
  expect(out.status).toBe(200);
  expect(await out.text()).toContain("Signed out");
  expect(out.headers.get("set-cookie")).toContain("__Host-wboard_session=; Path=/; Max-Age=0");
});

test("the dashboard fails closed without a session", async () => {
  const page = await dashboard("acme", new Request(`${H}/acme/`), "/", dashDeps);
  expect(page.status).toBe(302);
  expect(page.headers.get("location")).toBe("/auth/login?org=acme&next=%2Facme%2F");
  expect((await dashboard("acme", new Request(`${H}/acme/api/board`), "/api/board", dashDeps)).status).toBe(401);
  const junk = new Request(`${H}/acme/api/board`, { headers: { cookie: "__Host-wboard_session=junk" } });
  expect((await dashboard("acme", junk, "/api/board", dashDeps)).status).toBe(401);
  expect((await dashboard("acme", new Request(`${H}/acme/tokens.css`), "/tokens.css", dashDeps)).status).toBe(200);
  const icon = await dashboard("acme", new Request(`${H}/acme/favicon.svg`), "/favicon.svg", dashDeps);
  expect([icon.status, icon.headers.get("content-type")]).toEqual([200, "image/svg+xml"]);
  const unset = await dashboard("acme", new Request(`${H}/acme/`), "/", { ...dashDeps, app: "set secrets" });
  expect(unset.status).toBe(503);
});

test("a signed-in member reads the board, runners, and starts with their own token", async () => {
  const cookie = cookieOf(await signIn(), "__Host-wboard_session");
  const get = (path: string, init: RequestInit = {}) =>
    dashboard(
      "acme",
      new Request(`${H}/acme${path}`, { ...init, headers: { cookie, ...init.headers } }),
      path,
      dashDeps,
    );
  const html = await (await get("/")).text();
  expect(html).toContain('content="/auth/logout"');
  // The Feedback link fills in the signed-in login.
  expect(html).toContain('name="wboard-login" content="ada"');
  const csrf = /name="wboard-token" content="([^"]+)"/.exec(html)?.[1] ?? "";
  expect(csrf).toHaveLength(36);
  seen = [];
  expect((await get("/api/board")).status).toBe(200);
  expect(seen).toContain("/repos/acme/.github/contents/wboard.yml t-ada");
  expect(seen).toContain("/graphql t-ada");
  expect(await (await get("/api/runners")).json()).toHaveLength(1);
  const body = JSON.stringify({ runner: "r-1", task: "acme/app#1", harness: "codex" });
  const post = (token: string) =>
    get("/api/start", {
      method: "POST",
      body,
      headers: { origin: H, "content-type": "application/json", "x-wboard-token": token },
    });
  expect((await post("wrong")).status).toBe(403);
  expect((await post(csrf)).status).toBe(202);
  expect(presence.calls).toContain("POST /v1/start acme bearer t-ada");
});

test("a card's message goes to presence as the signed-in member, labeled human, naming no session", async () => {
  const cookie = cookieOf(await signIn(), "__Host-wboard_session");
  const get = (path: string, init: RequestInit = {}, jar = cookie) =>
    dashboard(
      "acme",
      new Request(`${H}/acme${path}`, { ...init, headers: { cookie: jar, ...init.headers } }),
      path,
      dashDeps,
    );
  const csrf = /name="wboard-token" content="([^"]+)"/.exec(await (await get("/")).text())?.[1] ?? "";
  const send = (jar: string) =>
    get(
      "/api/message",
      {
        method: "POST",
        body: JSON.stringify({ task: "acme/app#1", body: "status?", key: "k-1" }),
        headers: { origin: H, "content-type": "application/json", "x-wboard-token": csrf },
      },
      jar,
    );
  presence.messages = [];
  expect((await send(cookie)).status).toBe(202);
  expect(presence.calls).toContain("POST /v1/messages acme bearer t-ada");
  expect(presence.messages).toEqual([
    { session: null, to: { kind: "task", id: "acme/app#1" }, kind: "human", body: "status?", idempotencyKey: "k-1" },
  ]);
  // Without a member's session, nothing reaches presence.
  expect((await send("")).status).not.toBe(202);
  expect(presence.messages).toHaveLength(1);
});

test("an expiring token is refreshed once, and a revoked member is refused", async () => {
  const cookie = cookieOf(await signIn(), "__Host-wboard_session");
  now += 28_800_000;
  seen = [];
  const request = () => new Request(`${H}/acme/api/runners`, { headers: { cookie } });
  const [first, second] = await Promise.all([1, 2].map(() => dashboard("acme", request(), "/api/runners", dashDeps)));
  expect(first!.status).toBe(200);
  expect(second!.status).toBe(200);
  expect(seen.filter((call) => call.startsWith("/login/oauth/access_token"))).toHaveLength(1);
  expect(cookieOf(first!, "__Host-wboard_session")).not.toBe(cookie);
  const refreshed = cookieOf(first!, "__Host-wboard_session");
  const kept = await unseal(app.key, refreshed.slice("__Host-wboard_session=".length));
  expect(kept).toMatchObject({ login: "ada", userId: 42, accessToken: "t-ada2" });
  const outsider = { ...dashDeps, verifier: () => async () => undefined };
  const refused = await dashboard("acme", new Request(`${H}/acme/`, { headers: { cookie: refreshed } }), "/", outsider);
  expect(refused.status).toBe(403);
  expect(refused.headers.get("set-cookie")).toContain("Max-Age=0");
});

test("a request that loses a refresh race keeps its still-valid token, and a 401 leaves the cookie", async () => {
  const cookie = cookieOf(await signIn(), "__Host-wboard_session");
  now += 28_800_000 - 60_000;
  // Another isolate already spent the single-use refresh token.
  const spent: Fetch = async (input, init) =>
    new URL(input).pathname === "/login/oauth/access_token"
      ? Response.json({ error: "bad_refresh_token" })
      : fakeGitHub(input, init);
  const call = () =>
    dashboard("acme", new Request(`${H}/acme/api/runners`, { headers: { cookie } }), "/api/runners", {
      ...dashDeps,
      fetch: spent,
    });
  const raced = await call();
  expect(raced.status).toBe(200);
  expect(raced.headers.get("set-cookie")).toBeNull();
  now += 120_000;
  const expired = await call();
  expect(expired.status).toBe(401);
  expect(expired.headers.get("set-cookie")).toBeNull();
});

test("sign-in fails, with no session, when GitHub does not say which account the token is", async () => {
  const response = await signIn("anon");
  expect(response.status).toBe(502);
  expect(cookieOf(response, "__Host-wboard_session")).toBe("");
});

test("the dashboard serves key settings only to a signed-in member, keyed by their GitHub account ID", async () => {
  const signedOut = await dashboard("acme", new Request(`${H}/acme/api/credentials`), "/api/credentials", dashDeps);
  expect(signedOut.status).toBe(401);
  const cookie = cookieOf(await signIn(), "__Host-wboard_session");
  presence.calls = [];
  const request = new Request(`${H}/acme/api/credentials`, { headers: { cookie } });
  const response = await dashboard("acme", request, "/api/credentials", dashDeps);
  expect(await response.json()).toEqual({
    anthropic: { connected: false, canConnect: true, orgKey: false, payer: null },
  });
  // The first read migrates the person's old vault entries into bindings, all under their account ID.
  expect(presence.calls).toContain("GET /internal/bindings/42 acme null");
  expect(presence.calls).toContain("GET /internal/vault/payer/42 acme null");
  expect(presence.calls.every((call) => call.endsWith("/42 acme null"))).toBe(true);
});

test("the Connect panel asks the org's PresenceObject for the signed-in member's check-in", async () => {
  const cookie = cookieOf(await signIn(), "__Host-wboard_session");
  presence.calls = [];
  const response = await dashboard(
    "acme",
    new Request(`${H}/acme/api/connect`, { headers: { cookie } }),
    "/api/connect",
    dashDeps,
  );
  expect(await response.json()).toEqual({
    line: "claude mcp add --scope user --transport http wboard https://board.test/acme/mcp",
    connected: false,
  });
  expect(presence.calls).toEqual(["GET /internal/connected/ada acme null"]);
});

test("hosted routing keeps /<org>/v1 for the hub and sends the rest to the dashboard", async () => {
  const calls: string[] = [];
  const hosted: Hosted = {
    root: () => new Response("root"),
    auth: () => new Response("auth"),
    dashboard: async (org, _request, path) => new Response(`dash ${org} ${path}`),
    mcp: async (org) => new Response(`mcp ${org}`),
    wellKnown: () => new Response("well-known"),
  };
  const forward = async (org: string, request: Request) => (
    calls.push(new URL(request.url).pathname),
    new Response(org)
  );
  const route = async (path: string) => routeToOrg(new Request(`${H}${path}`), new Set(["acme"]), forward, hosted);
  expect(await (await route("/")).text()).toBe("root");
  expect(await (await route("/auth/login")).text()).toBe("auth");
  expect((await route("/ACME")).headers.get("location")).toBe("/acme/");
  expect(await (await route("/acme/")).text()).toBe("dash acme /");
  expect(await (await route("/acme/api/board")).text()).toBe("dash acme /api/board");
  expect(await (await route("/acme/tokens.css")).text()).toBe("dash acme /tokens.css");
  expect(await (await route("/acme/favicon.svg")).text()).toBe("dash acme /favicon.svg");
  expect(await (await route("/ACME/mcp")).text()).toBe("mcp acme");
  expect(await (await route("/.well-known/oauth-protected-resource/acme/mcp")).text()).toBe("well-known");
  await route("/acme/v1/presence");
  await route("/acme/v1/events");
  expect(calls).toEqual(["/v1/presence", "/v1/events"]);
  expect((await route("/other/")).status).toBe(404);
});
