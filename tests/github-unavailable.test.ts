import { afterEach, describe, expect, mock, test } from "bun:test";
import { dashboard } from "@/hosted/dashboard.ts";
import { serveMcp } from "@/hosted/mcp.ts";
import { mintToken } from "@/hosted/mcp-tokens.ts";
import { githubVerifier } from "@/presence/auth.ts";
import { authenticate } from "@/presence/router.ts";
import { GitHubUnavailable } from "@/presence/unavailable.ts";
import { BOARD, loadWorld } from "./fixtures/board-load.ts";

afterEach(() => mock.restore());

const answers = (status: number) => () => new Response("no", { status });
const failures: [string, () => Response][] = [
  ["403", answers(403)],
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

const presence = () => new Request(`${BOARD}/v1/presence`, { headers: { authorization: "Bearer t" } });

describe.each(failures)("GitHub answering %s", (_, fail) => {
  test.each(["/user", "/orgs/"] as const)("on %s lets nobody in and is not remembered", async (at) => {
    const gh = github(at, fail);
    const verify = githubVerifier("acme", gh.fetch);
    await expect(verify("t")).rejects.toBeInstanceOf(GitHubUnavailable);
    expect(((await authenticate(presence(), verify)) as Response).status).toBe(503);
    gh.state.broken = false;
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
  const gh = github("/user", answers(403));
  const verifier = githubVerifier("outage", gh.fetch);
  const deps = { ...w.deps, verifier: () => verifier };
  const headers = { cookie: w.cookie };
  const ask = (path: string) => dashboard("outage", new Request(`${BOARD}${path}`, { headers }), path, deps);
  for (const path of ["/api/runners", "/"]) {
    const refused = await ask(path);
    expect([refused.status, refused.headers.get("set-cookie")]).toEqual([503, null]);
  }
  gh.state.broken = false;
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
