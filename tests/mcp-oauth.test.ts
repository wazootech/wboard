import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import type { Fetch } from "@/core/fetch.ts";
import { type AuthDeps, handleAuth } from "@/hosted/auth-routes.ts";
import { codeSpender } from "@/hosted/codes.ts";
import { deriveKey, importKey } from "@/hosted/crypto.ts";
import { serveMcp } from "@/hosted/mcp.ts";
import { handleMcpAuth, orgOf } from "@/hosted/mcp-authorize.ts";
import { s256 } from "@/hosted/mcp-token-endpoint.ts";
import type { TokenResponse } from "@/hosted/mcp-tokens.ts";
import type { OAuthApp } from "@/hosted/oauth.ts";
import { wellKnown } from "@/hosted/well-known.ts";
import { githubVerifier } from "@/presence/auth.ts";
import { CodeStore, handleCodes } from "@/worker/codes.ts";

const LOGINS: Record<string, string> = { "t-ada": "ada", "t-ada2": "ada", "t-eve": "eve" };
const GRANTS: Record<string, [string, string]> = { good: ["t-ada", "rm1"], eve: ["t-eve", "rm9"] };
// GitHub's refresh tokens are single-use: rm1 renews once, and a second use of it fails.
const spentRefresh = new Set<string>();
let refreshCalls = 0;
const MEMBERS = new Set(["ada"]);
let now = 1_000_000;

const fakeGitHub: Fetch = async (input, init) => {
  const url = new URL(input);
  const token = /^bearer (\S+)$/i.exec(new Headers(init.headers).get("authorization") ?? "")?.[1] ?? "";
  if (url.pathname === "/login/oauth/access_token") {
    const body = new URLSearchParams(String(init.body));
    const refresh = body.get("refresh_token");
    if (refresh) refreshCalls++;
    const usable = refresh === "rm1" && !spentRefresh.has(refresh);
    if (refresh) spentRefresh.add(refresh);
    const grant = refresh ? (usable ? ["t-ada2", "rm2"] : undefined) : GRANTS[body.get("code") ?? ""];
    if (!grant) return Response.json({ error: "bad_verification_code" });
    // GitHub's refresh tokens last about six months; wboard's own must still expire after 30 days.
    const lives = { expires_in: 28_800, refresh_token_expires_in: 15_897_600 };
    return Response.json({ access_token: grant[0], refresh_token: grant[1], ...lives });
  }
  if (url.pathname === "/user")
    return LOGINS[token] ? Response.json({ login: LOGINS[token], id: 42 }) : new Response(null, { status: 401 });
  const member = /^\/orgs\/acme\/members\/(.+)$/.exec(url.pathname)?.[1];
  if (member) return new Response(null, { status: MEMBERS.has(member) ? 204 : 404 });
  return new Response("unexpected", { status: 500 });
};

const secret = "ef".repeat(32);
const app: OAuthApp = {
  clientId: "Iv1.test",
  clientSecret: "shh",
  key: (await importKey(secret))!,
  vaultKey: (await deriveKey(secret, "wboard credentials"))!,
  mcpKey: (await deriveKey(secret, "wboard mcp"))!,
  sessionKey: (await deriveKey(secret, "wboard session token"))!,
  listKey: (await deriveKey(secret, "wboard backfill list"))!,
};
const verifier = () => githubVerifier("acme", fakeGitHub, () => now);
const db = new Database(":memory:");
// Like a Durable Object's exec, this runs each statement at once, not when its rows are read.
const exec = (query: string, ...bindings: (string | number | null)[]) => {
  const rows = db.query(query).all(...bindings) as Record<string, unknown>[];
  return { toArray: () => rows };
};
const codes = new CodeStore({ exec }, () => now);
const presence = () => ({ fetch: async (request: Request) => handleCodes(request, codes) });
const deps: AuthDeps = {
  app,
  orgs: new Set(["acme"]),
  verifier,
  fetch: fakeGitHub,
  now: () => now,
  spendCode: codeSpender(presence),
};
const H = "https://board.test";
const CALLBACK = "http://localhost:4567/callback";
const VERIFIER = "v".repeat(50);

const post = (path: string, body: string, headers: Record<string, string> = {}) =>
  handleMcpAuth(new Request(`${H}${path}`, { method: "POST", body, headers }), deps);
const form = (fields: Record<string, string>) => new URLSearchParams(fields).toString();
const cookieOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .find((cookie) => cookie.startsWith("__Host-wboard_oauth="))
    ?.split(";")[0] ?? "";

async function register(redirects = [CALLBACK]): Promise<string> {
  const response = await post(
    "/auth/mcp/register",
    JSON.stringify({ redirect_uris: redirects, client_name: "Claude" }),
  );
  expect(response.status).toBe(201);
  return ((await response.json()) as { client_id: string }).client_id;
}

/** signIn runs consent, GitHub, and the callback, and returns where the browser lands. */
async function signIn(clientId: string, code = "good", redirect = CALLBACK): Promise<Response> {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirect,
    code_challenge: await s256(VERIFIER),
    code_challenge_method: "S256",
    state: "client-state",
    resource: `${H}/acme/mcp`,
  });
  const page = await handleMcpAuth(new Request(`${H}/auth/mcp/authorize?${query}`), deps);
  expect(page.status).toBe(200);
  expect(page.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
  const state = /name="state" value="([^"]+)"/.exec(await page.text())?.[1] ?? "";
  const cookie = cookieOf(page);
  const ctype = { "content-type": "application/x-www-form-urlencoded" };
  expect((await post("/auth/mcp/allow", form({ state }), ctype)).status).toBe(400);
  expect((await post("/auth/mcp/allow", form({ state: "guess" }), { ...ctype, cookie })).status).toBe(400);
  const allowed = await post("/auth/mcp/allow", form({ state }), { ...ctype, cookie });
  const github = new URL(allowed.headers.get("location") ?? "");
  expect([allowed.status, github.searchParams.get("redirect_uri")]).toEqual([303, `${H}/auth/callback`]);
  const back = `${H}/auth/callback?code=${code}&state=${github.searchParams.get("state")}`;
  return handleAuth(new Request(back, { headers: { cookie } }), deps);
}

const exchange = (fields: Record<string, string>) => post("/auth/mcp/token", form(fields));

test("the metadata points clients at registration, authorization with S256, and the token endpoint", async () => {
  const doc = await wellKnown(new Request(`${H}/.well-known/oauth-authorization-server`), deps.orgs).json();
  expect(doc).toMatchObject({
    issuer: H,
    registration_endpoint: `${H}/auth/mcp/register`,
    code_challenge_methods_supported: ["S256"],
  });
  expect(orgOf(`${H}/acme/mcp`, H, deps.orgs)).toBe("acme");
  expect(orgOf(`${H}/other/mcp`, H, deps.orgs)).toBeUndefined();
  expect(orgOf("https://evil.test/acme/mcp", H, deps.orgs)).toBeUndefined();
  expect(orgOf(null, H, deps.orgs)).toBe("acme");
});

test("a member signs in, gets tokens for the code and verifier, uses them, and refreshes", async () => {
  const clientId = await register();
  // A loopback redirect may come back on another port than the one registered.
  const landed = await signIn(clientId, "good", "http://localhost:9999/callback");
  const back = new URL(landed.headers.get("location") ?? "");
  expect(back.origin + back.pathname).toBe("http://localhost:9999/callback");
  expect([back.searchParams.get("state"), back.searchParams.get("iss")]).toEqual(["client-state", H]);
  const code = back.searchParams.get("code") ?? "";
  expect(code).not.toContain("t-ada");
  const base = {
    grant_type: "authorization_code",
    code,
    client_id: clientId,
    redirect_uri: back.origin + back.pathname,
  };
  expect((await exchange({ ...base, code_verifier: "w".repeat(50) })).status).toBe(400);
  expect((await exchange({ ...base, code_verifier: VERIFIER, client_id: await register() })).status).toBe(400);
  const ok = await exchange({ ...base, code_verifier: VERIFIER, resource: `${H}/acme/mcp` });
  const tokens = (await ok.json()) as TokenResponse;
  expect([ok.status, tokens.token_type, tokens.expires_in]).toEqual([200, "Bearer", 3600]);
  // A code is redeemed once, even inside its minute.
  expect((await exchange({ ...base, code_verifier: VERIFIER })).status).toBe(400);
  const mcp = (token: string) =>
    serveMcp(
      "acme",
      new Request(`${H}/acme/mcp`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
      {
        ...deps,
        presence: () => ({ fetch: async () => new Response() }),
        boards: () => ({ fetch: async () => new Response() }),
      },
    );
  expect((await mcp(tokens.access_token)).status).toBe(200);
  expect((await mcp(tokens.refresh_token)).status).toBe(401);
  now += 28_800_000 - 60_000;
  const refresh = (token: string, client = clientId) =>
    exchange({ grant_type: "refresh_token", refresh_token: token, client_id: client });
  // A refresh token works only for the client it was issued to.
  expect((await exchange({ grant_type: "refresh_token", refresh_token: tokens.refresh_token })).status).toBe(400);
  expect((await refresh(tokens.refresh_token, await register())).status).toBe(400);
  // Two refreshes at once share GitHub's single-use refresh token instead of spending it twice.
  const [renewed, twin] = await Promise.all([refresh(tokens.refresh_token), refresh(tokens.refresh_token)]);
  expect([renewed.status, twin.status, refreshCalls]).toEqual([200, 200, 1]);
  const fresh = (await renewed.json()) as TokenResponse;
  expect((await mcp(fresh.access_token)).status).toBe(200);
  // Far from GitHub's six months, wboard's refresh token stops after 30 days.
  now += 30 * 86_400_000 + 1;
  expect((await refresh(fresh.refresh_token)).status).toBe(400);
  now -= 30 * 86_400_000 + 1;
  MEMBERS.delete("ada");
  now += 5 * 60_000 + 1;
  const outsider = await refresh(fresh.refresh_token);
  expect(outsider.status).toBe(400);
  MEMBERS.add("ada");
});

test("a non-member gets no code, and unknown apps and return addresses are refused", async () => {
  const clientId = await register();
  const eve = await signIn(clientId, "eve");
  expect(eve.status).toBe(403);
  expect(eve.headers.get("location")).toBeNull();
  const evil = await post("/auth/mcp/register", JSON.stringify({ redirect_uris: ["http://evil.test/cb"] }));
  expect(evil.status).toBe(400);
  const query = (fields: Record<string, string>) =>
    handleMcpAuth(new Request(`${H}/auth/mcp/authorize?${new URLSearchParams(fields)}`), deps);
  expect((await query({ client_id: clientId, redirect_uri: "https://evil.test/cb" })).status).toBe(400);
  expect((await query({ client_id: "wbc_forged", redirect_uri: CALLBACK })).status).toBe(400);
  const noPkce = await query({ client_id: clientId, redirect_uri: CALLBACK, response_type: "code", state: "s" });
  // A bad request shows an error page: a redirect would bounce people to any address a self-registered app names.
  expect([noPkce.status, noPkce.headers.get("location")]).toEqual([400, null]);
  expect((await exchange({ grant_type: "password" })).status).toBe(400);
  expect((await exchange({ grant_type: "authorization_code", code: "wbm_forged" })).status).toBe(400);
});
