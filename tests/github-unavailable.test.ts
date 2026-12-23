import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { dashboard } from "@/hosted/dashboard.ts";
import { serveMcp } from "@/hosted/mcp.ts";
import { SESSION_COOKIE, sessionCookie } from "@/hosted/session.ts";
import { mintToken } from "@/hosted/mcp-tokens.ts";
import { githubVerifier } from "@/presence/auth.ts";
import { authenticate } from "@/presence/router.ts";
import { GitHubUnavailable } from "@/presence/unavailable.ts";
import { BOARD, loadWorld } from "./fixtures/board-load.ts";

afterEach(() => mock.restore());

const answers = (status: number) => () => new Response("no", { status });
const limited = () => new Response("slow down", { status: 403, headers: { "retry-after": "60" } });
const failures: [string, () => Response][] = [
  ["a rate-limit 403", limited],
  ["a 403 that says rate limit", () => new Response("You have exceeded a secondary rate limit", { status: 403 })],
  ["429", answers(429)],
  ["500", answers(500)],
  [
    "a timeout",
    () => {
      throw new DOMException("timed out", "TimeoutError");
    },
  ],
];

/** github answers both membership reads, or gives `fail` for the one `at` names while `broken` is set. */
function github(at: "/user" | "/orgs/", fail: () => Response) {
  const state = { broken: true, calls: 0 };
  const fetch = (async (input: string | URL | Request) => {
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
    state.calls += 1;
    if (state.broken && path.startsWith(at)) return fail();
    if (path === "/user") return Response.json({ login: "ada", id: 42 });
    return new Response(null, { status: 204 });
  }) as typeof globalThis.fetch;
  return { state, fetch };
}

/** clock is a time a test moves past the pause after a failure. */
function clock() {
  let at = 0;
  return { now: () => at, pass: (seconds = 61) => void (at += seconds * 1000) };
}

const presence = () => new Request(`${BOARD}/v1/presence`, { headers: { authorization: "Bearer t" } });

describe.each(failures)("GitHub answering %s", (_, fail) => {
  test.each(["/user", "/orgs/"] as const)("on %s lets nobody in and is not remembered", async (at) => {
    const gh = github(at, fail);
    const time = clock();
    const verify = githubVerifier("acme", gh.fetch, time.now);
    await expect(verify("t")).rejects.toBeInstanceOf(GitHubUnavailable);
    expect(((await authenticate(presence(), verify)) as Response).status).toBe(503);
    gh.state.broken = false;
    time.pass();
    expect(await verify("t")).toBe("ada");
  });
});

test.each([
  ["a bad token", "/user", 401],
  ["a non-member", "/orgs/", 404],
] as const)("%s is a real answer: refused and remembered", async (_, at, status) => {
  const gh = github(at, answers(status));
  const verify = githubVerifier("acme", gh.fetch);
  expect(((await authenticate(presence(), verify)) as Response).status).toBe(401);
  const asked = gh.state.calls;
  gh.state.broken = false;
  expect(await verify("t")).toBeUndefined();
  expect(gh.state.calls).toBe(asked);
});

test("the dashboard answers 503 and keeps the cookie, so the same sign-in works once GitHub answers", async () => {
  const w = await loadWorld("outage", undefined);
  const gh = github("/user", limited);
  const time = clock();
  const verifier = githubVerifier("outage", gh.fetch, time.now);
  const deps = { ...w.deps, verifier: () => verifier };
  const headers = { cookie: w.cookie };
  const ask = (path: string) => dashboard("outage", new Request(`${BOARD}${path}`, { headers }), path, deps);
  for (const path of ["/api/runners", "/"]) {
    const refused = await ask(path);
    expect([refused.status, refused.headers.get("set-cookie")]).toEqual([503, null]);
  }
  gh.state.broken = false;
  time.pass();
  expect((await ask("/api/runners")).status).toBe(200);
});

test("a real non-member is still refused and signed out", async () => {
  const w = await loadWorld("outsider", undefined);
  const verifier = githubVerifier("outsider", github("/orgs/", answers(404)).fetch);
  const request = new Request(`${BOARD}/api/runners`, { headers: { cookie: w.cookie } });
  const refused = await dashboard("outsider", request, "/api/runners", { ...w.deps, verifier: () => verifier });
  expect(refused.status).toBe(403);
  expect(refused.headers.get("set-cookie")).toContain("Max-Age=0");
});

test("the presence object answers 503 to a client when its own check gets no answer", async () => {
  const w = await loadWorld("outage-object", undefined, { atOnce: 0, aMinute: 0 });
  for (const path of ["/v1/presence", "/v1/messages/waiting", "/v1/events/export"]) {
    const request = new Request(`https://presence.internal${path}`, { headers: { authorization: "bearer t" } });
    expect((await w.object.fetch(request)).status).toBe(503);
  }
});

test("MCP answers 503, not a sign-in challenge or a refusal", async () => {
  const w = await loadWorld("outage-mcp", undefined);
  const verifier = githubVerifier("outage-mcp", github("/user", answers(500)).fetch);
  const grant = { login: "ada", userId: 42, accessToken: "g", org: "outage-mcp" };
  const { token } = await mintToken(w.deps.app.mcpKey, "access", Date.now(), { grant });
  const headers = { authorization: `Bearer ${token}` };
  const request = new Request(`${BOARD}/outage-mcp/mcp`, { method: "POST", headers });
  const response = await serveMcp("outage-mcp", request, { ...w.deps, verifier: () => verifier });
  expect(response.status).toBe(503);
});

test.each([
  ["SAML single sign-on", { "x-github-sso": "required; url=https://github.com/x" }, "SAML single sign-on for acme"],
  ["a missing permission", {}, "Members permission"],
] as const)("a 403 for %s lets nobody in and says what to do", async (_, headers, words) => {
  const gh = github("/orgs/", () => new Response("Resource not accessible", { status: 403, headers }));
  const time = clock();
  const verify = githubVerifier("acme", gh.fetch, time.now);
  const refused = (await authenticate(presence(), verify)) as Response;
  expect([refused.status, refused.headers.get("retry-after")]).toEqual([403, null]);
  expect(((await refused.json()) as { error: string }).error).toContain(words);
  gh.state.broken = false;
  time.pass(15);
  expect(await verify("t")).toBe("ada");
});

test.each([302, 401])("%i on the members read is a real answer: not a member", async (status) => {
  const gh = github("/orgs/", answers(status));
  expect(await githubVerifier("acme", gh.fetch)("t")).toBeUndefined();
});

test("a read GitHub never answers is given up after the time limit", async () => {
  const real = AbortSignal.timeout.bind(AbortSignal);
  const asked: number[] = [];
  spyOn(AbortSignal, "timeout").mockImplementation((ms) => (asked.push(ms), real(5)));
  const hung = ((_: unknown, init?: RequestInit) =>
    new Promise((_done, fail) => {
      init?.signal?.addEventListener("abort", () => fail(init.signal!.reason));
    })) as typeof globalThis.fetch;
  await expect(githubVerifier("acme", hung)("t")).rejects.toBeInstanceOf(GitHubUnavailable);
  expect(asked).toEqual([10_000]);
});

test("a 503 still saves a refreshed cookie, since GitHub's refresh token works once", async () => {
  const w = await loadWorld("refreshed", undefined);
  const stale = {
    login: "ada",
    userId: 42,
    accessToken: "old",
    csrf: "c",
    refreshToken: "r-outage",
    expiresAt: Date.now(),
  };
  const cookie = (await sessionCookie(new Request(BOARD), w.deps, stale)).split(";")[0]!;
  const fetch = (async () =>
    Response.json({ access_token: "new", refresh_token: "r2", expires_in: 28800 })) as unknown as typeof w.deps.fetch;
  const verifier = githubVerifier("refreshed", github("/user", limited).fetch);
  const request = new Request(`${BOARD}/api/runners`, { headers: { cookie } });
  const response = await dashboard("refreshed", request, "/api/runners", {
    ...w.deps,
    fetch,
    verifier: () => verifier,
  });
  expect(response.status).toBe(503);
  expect(response.headers.get("set-cookie")).toContain(`${SESSION_COOKIE}=`);
  expect(response.headers.get("set-cookie")).not.toContain("Max-Age=0");
});

test('an owner check with no answer is 503 on the dashboard, not "only owners"', async () => {
  const w = await loadWorld("owners", undefined);
  const verifier = () => async () => "ada";
  const fetch = (async () => new Response("", { status: 502 })) as unknown as typeof w.deps.fetch;
  const request = new Request(`${BOARD}/settings`, { headers: { cookie: w.cookie } });
  const response = await dashboard("owners", request, "/settings", { ...w.deps, fetch, verifier });
  expect([response.status, response.headers.get("set-cookie")]).toEqual([503, null]);
  expect(await response.text()).toContain("Try again");
});

test.each([
  ["no retry-after", {}, 15],
  ["a short one", { "retry-after": "1" }, 15],
  ["a longer one", { "retry-after": "40" }, 40],
  ["a very long one", { "retry-after": "3600" }, 60],
] as const)(
  "after a failure with %s nothing is asked for that long, and nobody gets in",
  async (_, headers, seconds) => {
    const gh = github("/user", () => new Response("slow down", { status: 429, headers }));
    const time = clock();
    const verify = githubVerifier("acme", gh.fetch, time.now);
    await expect(verify("t")).rejects.toBeInstanceOf(GitHubUnavailable);
    gh.state.broken = false;
    time.pass(seconds - 1);
    const held = (await authenticate(presence(), verify)) as Response;
    expect([held.status, held.headers.get("retry-after"), gh.state.calls]).toEqual([503, String(seconds), 1]);
    time.pass(1);
    expect(await verify("t")).toBe("ada");
    expect(gh.state.calls).toBe(3);
  },
);

test("a 403 with no requests left is a limit, not a lasting refusal", async () => {
  const headers = { "x-ratelimit-remaining": "0" };
  const gh = github("/user", () => new Response("no", { status: 403, headers }));
  await expect(githubVerifier("acme", gh.fetch)("t")).rejects.toMatchObject({ status: 503 });
});

test("the page a lasting 403 shows names the permission and offers signing out", async () => {
  const w = await loadWorld("forbidden", undefined);
  const verifier = githubVerifier("forbidden", github("/user", answers(403)).fetch);
  const request = new Request(`${BOARD}/`, { headers: { cookie: w.cookie } });
  const response = await dashboard("forbidden", request, "/", { ...w.deps, verifier: () => verifier });
  const page = await response.text();
  expect([response.status, response.headers.get("set-cookie")]).toEqual([403, null]);
  for (const words of ["GitHub refused the check", "Members permission", "/auth/logout"]) expect(page).toContain(words);
});
