import { describe, expect, spyOn, test } from "bun:test";
import { type AuthDeps, handleAuth } from "@/hosted/auth-routes.ts";
import { handleMcpAuth } from "@/hosted/mcp-authorize.ts";
import { mintToken, openToken } from "@/hosted/mcp-tokens.ts";
import { githubVerifier } from "@/presence/auth.ts";
import { dashboard } from "@/hosted/dashboard.ts";
import { currentSession, sessionCookie, sharedRefresh } from "@/hosted/session.ts";
import { GitHubUnavailable } from "@/presence/unavailable.ts";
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

const failures: [string, () => Response][] = [
  ["a 502", () => new Response("", { status: 502 })],
  ["a 429", () => new Response("", { status: 429 })],
  ["a 503 with an error body", () => Response.json({ error: "server_error" }, { status: 503 })],
  ["an empty answer", () => Response.json({})],
  ["a page that is no answer", () => new Response("<html>")],
  [
    "a network error",
    () => {
      throw new TypeError("offline");
    },
  ],
];

/** expiring is a sign-in whose GitHub token call gives `answer`. */
function tokenCall(answer: () => Response) {
  const fetch = (async (input: string | URL | Request) =>
    String(input instanceof Request ? input.url : input).includes("access_token")
      ? answer()
      : new Response("", { status: 500 })) as typeof globalThis.fetch;
  return { ...deps(500), fetch };
}

const asConnector = async (left: number, d: AuthDeps) => {
  const grant = { login: "ada", userId: 42, org: "acme", accessToken: "old", refreshToken: `c-${Math.random()}` };
  const opened = { grant: { ...grant, expiresAt: Date.now() + left }, client: "c1" };
  const { token } = await mintToken(key, "refresh", Date.now(), opened);
  const body = new URLSearchParams({ grant_type: "refresh_token", refresh_token: token, client_id: "c1" }).toString();
  return handleMcpAuth(new Request(`${H}/auth/mcp/token`, { method: "POST", body }), d);
};

const asBrowser = async (d: AuthDeps) => {
  const stale = { login: "ada", csrf: "c", accessToken: "old", refreshToken: `b-${Math.random()}`, expiresAt: 1 };
  const cookie = (await sessionCookie(new Request(H), d, stale)).split(";")[0]!;
  return currentSession(new Request(H, { headers: { cookie } }), d);
};

describe.each(failures)("a token call that gets %s", (_, answer) => {
  test("is no refusal: a connector gets 503 and a browser keeps its session", async () => {
    const connector = await asConnector(-1, tokenCall(answer));
    expect(connector.status).toBe(503);
    await expect(asBrowser(tokenCall(answer))).rejects.toBeInstanceOf(GitHubUnavailable);
  });
});

test("GitHub saying no is a refusal", async () => {
  const no = () => Response.json({ error: "bad_refresh_token" });
  const connector = await asConnector(-1, tokenCall(no));
  expect(connector.status).toBe(400);
  expect(await asBrowser(tokenCall(no))).toBeUndefined();
});

test("an unanswered call is asked again only after a pause, and only that token waits", async () => {
  let calls = 0;
  let at = Date.now();
  const d = { ...tokenCall(() => (calls++, new Response("", { status: 502 }))), now: () => at };
  const ask = (token: string) => expect(sharedRefresh(d, token)).rejects.toBeInstanceOf(GitHubUnavailable);
  await ask("paused");
  at += 14_000;
  await ask("paused");
  expect(calls).toBe(1);
  await ask("another");
  expect(calls).toBe(2);
  at += 1_000;
  await ask("paused");
  expect(calls).toBe(3);
});

test("a longer retry-after on the token call is honoured", async () => {
  let calls = 0;
  let at = Date.now();
  const limit = () => (calls++, new Response("", { status: 429, headers: { "retry-after": "40" } }));
  const d = { ...tokenCall(limit), now: () => at };
  await expect(sharedRefresh(d, "limited")).rejects.toMatchObject({ retryAfter: 40 });
  at += 39_000;
  await expect(sharedRefresh(d, "limited")).rejects.toBeInstanceOf(GitHubUnavailable);
  expect(calls).toBe(1);
});

test.each([403, 429])("a %i from the token call is no refusal, even with an error in it", async (status) => {
  const d = tokenCall(() => Response.json({ error: "slow_down" }, { status }));
  await expect(sharedRefresh(d, `status-${status}`)).rejects.toBeInstanceOf(GitHubUnavailable);
});

test("a token call GitHub never answers is given up after ten seconds", async () => {
  const real = AbortSignal.timeout.bind(AbortSignal);
  const asked: number[] = [];
  const spy = spyOn(AbortSignal, "timeout").mockImplementation((ms) => (asked.push(ms), real(5)));
  const hung = ((_: unknown, init?: RequestInit) =>
    new Promise((_done, fail) => {
      init?.signal?.addEventListener("abort", () => fail(init.signal!.reason));
    })) as typeof globalThis.fetch;
  try {
    await expect(sharedRefresh({ ...deps(500), fetch: hung }, "hung")).rejects.toBeInstanceOf(GitHubUnavailable);
    expect(asked).toEqual([10_000]);
  } finally {
    spy.mockRestore();
  }
});

test("the dashboard answers a refresh with no answer as 503, and leaves the cookie", async () => {
  const d = tokenCall(() => new Response("", { status: 502 }));
  const stale = { login: "ada", csrf: "c", accessToken: "old", refreshToken: "dash", expiresAt: 1 };
  const cookie = (await sessionCookie(new Request(H), d, stale)).split(";")[0]!;
  const request = new Request(`${H}/api/runners`, { headers: { cookie } });
  const stub = { fetch: async () => new Response("") };
  const all = { ...d, presence: () => stub, boards: () => stub };
  const response = await dashboard("acme", request, "/api/runners", all);
  expect([response.status, response.headers.get("set-cookie")]).toEqual([503, null]);
});

test("a token that still works is used when its renewal gets no answer", async () => {
  const down = tokenCall(() => new Response("", { status: 502 }));
  const stale = { login: "ada", csrf: "c", accessToken: "old", refreshToken: "soon", expiresAt: Date.now() + 60_000 };
  const cookie = (await sessionCookie(new Request(H), down, stale)).split(";")[0]!;
  const current = await currentSession(new Request(H, { headers: { cookie } }), down);
  expect(current!.session.accessToken).toBe("old");
  // The connector goes on to the membership check, which gets no answer either.
  const connector = await asConnector(60_000, { ...down, verifier: () => async () => "ada" });
  expect(connector.status).toBe(200);
});

test("sign-in whose code exchange gets no answer offers to try again", async () => {
  const d = tokenCall(() => new Response("", { status: 502 }));
  const login = await handleAuth(new Request(`${H}/auth/login?org=acme&next=/acme/`), d);
  const state = new URL(login.headers.get("location")!).searchParams.get("state");
  const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
  const back = new Request(`${H}/auth/callback?code=c&state=${state}`, { headers: { cookie } });
  const response = await handleAuth(back, d);
  expect(response.status).toBe(502);
  expect(await response.text()).toContain("Try again");
});
