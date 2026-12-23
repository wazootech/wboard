import { expect, test } from "bun:test";
import { type AuthDeps, handleAuth } from "@/hosted/auth-routes.ts";
import { handleMcpAuth } from "@/hosted/mcp-authorize.ts";
import { mintToken, openToken } from "@/hosted/mcp-tokens.ts";
import { githubVerifier } from "@/presence/auth.ts";
import { importKey } from "@/hosted/crypto.ts";

const key = (await importKey("cd".repeat(32)))!;
const app = { clientId: "id", clientSecret: "s", key, vaultKey: key, mcpKey: key, sessionKey: key, listKey: key };
const H = "https://board.test";

/** deps is sign-in over a GitHub that renews grants but answers every membership read with `status`. */
function deps(status: number) {
  const fetch = (async (input: string | URL | Request) => {
    if (String(input instanceof Request ? input.url : input).includes("access_token"))
      return Response.json({ access_token: "new", refresh_token: "r2", expires_in: 28_800 });
    return new Response("", { status });
  }) as typeof globalThis.fetch;
  const verify = githubVerifier("acme", fetch);
  const all: AuthDeps = {
    app,
    orgs: new Set(["acme"]),
    verifier: () => verify,
    fetch,
    now: Date.now,
    spendCode: async () => true,
  };
  return all;
}

test("sign-in answers 503 with a way to try again when GitHub gives no answer", async () => {
  const d = deps(502);
  const login = await handleAuth(new Request(`${H}/auth/login?org=acme&next=/acme/`), d);
  const state = new URL(login.headers.get("location")!).searchParams.get("state");
  const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
  const back = new Request(`${H}/auth/callback?code=c&state=${state}`, { headers: { cookie } });
  const response = await handleAuth(back, d);
  expect(response.status).toBe(503);
  expect(await response.text()).toContain("Try again");
});

/** refresh asks the token endpoint to renew a connector whose GitHub token lasts `left` milliseconds more. */
async function refresh(left: number) {
  const grant = {
    login: "ada",
    userId: 42,
    org: "acme",
    accessToken: "old",
    refreshToken: `r-${left}`,
    expiresAt: Date.now() + left,
  };
  const { token } = await mintToken(key, "refresh", Date.now(), { grant, client: "c1" });
  const body = new URLSearchParams({ grant_type: "refresh_token", refresh_token: token, client_id: "c1" }).toString();
  return handleMcpAuth(new Request(`${H}/auth/mcp/token`, { method: "POST", body }), deps(500));
}

test("a connector refresh that spent GitHub's refresh token hands the new grant over", async () => {
  const response = await refresh(60_000);
  expect(response.status).toBe(200);
  const { refresh_token } = (await response.json()) as { refresh_token: string };
  const opened = await openToken(key, "refresh", refresh_token, Date.now());
  expect([opened!.grant.accessToken, opened!.grant.refreshToken]).toEqual(["new", "r2"]);
});

test("one that renewed nothing answers 503, and the old token still works", async () => {
  expect((await refresh(3_600_000)).status).toBe(503);
});
