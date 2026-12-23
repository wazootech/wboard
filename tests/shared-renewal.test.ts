import { expect, test } from "bun:test";
import { currentSession, sessionCookie, sharedRefresh } from "@/hosted/session.ts";
import { importKey } from "@/hosted/crypto.ts";
import { GitHubUnavailable } from "@/presence/unavailable.ts";

// On Workers a request can't wait on another's promise, which Bun can't show: here the first call never settles, as one
// does when the request that made it has ended. The workerd check is in scripts/smoke_overlap.ts.
const key = (await importKey("ab".repeat(32)))!;

function world(answer: () => Promise<Response>) {
  const clock = { now: 1_000 };
  let calls = 0;
  const fetch = () => (calls++, answer());
  const app = { clientId: "id", clientSecret: "s", key, vaultKey: key, mcpKey: key, sessionKey: key, listKey: key };
  const deps = { app, fetch, now: () => clock.now };
  return { deps, clock, calls: () => calls };
}

const grant = () => Response.json({ access_token: "a2", refresh_token: "r2", expires_in: 28_800 });
const stuck = () => new Promise<Response>(() => {});

test("requests at once spend a refresh token once and all get the grant", async () => {
  const w = world(async () => (await Bun.sleep(80), grant()));
  const got = await Promise.all([1, 2, 3].map(() => sharedRefresh(w.deps, "together")));
  expect(got.map((one) => one?.accessToken)).toEqual(["a2", "a2", "a2"]);
  expect(w.calls()).toBe(1);
});

test("a request gives up on a call that does not come back, and does not spend the token again", async () => {
  const w = world(stuck);
  void sharedRefresh(w.deps, "gone");
  await expect(sharedRefresh(w.deps, "gone", 120)).rejects.toBeInstanceOf(GitHubUnavailable);
  expect(w.calls()).toBe(1);
  // Past the limit nobody polls for it again.
  w.clock.now += 20_000;
  const before = performance.now();
  await expect(sharedRefresh(w.deps, "gone")).rejects.toBeInstanceOf(GitHubUnavailable);
  expect(performance.now() - before).toBeLessThan(1_000);
});

test("such a request keeps the old token while it works, and is 503, not signed out, after", async () => {
  const w = world(stuck);
  for (const [refreshToken, expiresAt] of [
    ["old-works", 60_000],
    ["old-done", 500],
  ] as const) {
    const session = { login: "ada", accessToken: "a1", csrf: "c", refreshToken, expiresAt };
    const cookie = (await sessionCookie(new Request("https://x.test"), w.deps, session)).split(";")[0]!;
    const request = new Request("https://x.test", { headers: { cookie } });
    void sharedRefresh(w.deps, refreshToken);
    w.clock.now += 20_000;
    const read = currentSession(request, w.deps);
    if (expiresAt > w.clock.now) expect((await read)?.session.accessToken).toBe("a1");
    else await expect(read).rejects.toBeInstanceOf(GitHubUnavailable);
  }
});
