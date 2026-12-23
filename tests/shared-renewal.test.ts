import Anthropic from "@anthropic-ai/sdk";
import { expect, spyOn, test } from "bun:test";
import { currentSession, sessionCookie, sharedRefresh } from "@/hosted/session.ts";
import { keyFor } from "@/hosted/index.ts";
import { importKey } from "@/hosted/crypto.ts";
import { ConfigError } from "@/config/parse.ts";
import { Said } from "@/core/scm/transient.ts";
import { GitHubError } from "@/github/client.ts";
import { PresenceError } from "@/presence/client.ts";
import { GitHubUnavailable } from "@/presence/unavailable.ts";
import { ourWords } from "@/web/our-words.ts";
import { HostLinkError } from "@/worker/host-link.ts";

// On Workers a request can't wait on another's promise, which Bun can't show: here the first call never settles, as one
// does when the request that made it has ended. The workerd check is in scripts/smoke_overlap.ts.
const key = (await importKey("ab".repeat(32)))!;

/** world has a fake clock that only `pause` moves, so nothing here waits for real. */
function world(answer: () => Promise<Response>) {
  const clock = { now: 1_000 };
  let calls = 0;
  const fetch = () => (calls++, answer());
  const app = { clientId: "id", clientSecret: "s", key, vaultKey: key, mcpKey: key, sessionKey: key, listKey: key };
  const pause = async (ms: number) => void (clock.now += ms);
  const deps = { app, fetch, now: () => clock.now, pause };
  return { deps, clock, calls: () => calls };
}

const grant = () => Response.json({ access_token: "a2", refresh_token: "r2", expires_in: 28_800 });
const stuck = () => new Promise<Response>(() => {});

test("requests at once spend a refresh token once, and it is kept alive for later ones", async () => {
  const answered = Promise.withResolvers<Response>();
  const w = world(() => answered.promise);
  const kept: Promise<unknown>[] = [];
  const deps = { ...w.deps, waitUntil: (work: Promise<unknown>) => void kept.push(work), pause: async () => {} };
  const got = [1, 2, 3].map(() => sharedRefresh(deps, "together"));
  expect(kept).toHaveLength(1);
  answered.resolve(grant());
  expect((await Promise.all(got)).map((one) => one?.accessToken)).toEqual(["a2", "a2", "a2"]);
  await kept[0];
  expect(w.calls()).toBe(1);
});

test("waiters are told GitHub did not answer, and the token is left alone for a pause", async () => {
  const answered = Promise.withResolvers<Response>();
  const w = world(() => answered.promise);
  const deps = { ...w.deps, pause: async () => {} };
  const got = [1, 2].map(() => sharedRefresh(deps, "down").catch((error: unknown) => error));
  answered.resolve(new Response("", { status: 502 }));
  for (const error of await Promise.all(got)) expect(error).toBeInstanceOf(GitHubUnavailable);
  w.clock.now += 14_999;
  await expect(sharedRefresh(deps, "down")).rejects.toBeInstanceOf(GitHubUnavailable);
  expect(w.calls()).toBe(1);
  w.clock.now += 1;
  await expect(sharedRefresh(deps, "down")).rejects.toBeInstanceOf(GitHubUnavailable);
  expect(w.calls()).toBe(2);
});

test("a request gives up on a call 11 s old, and does not spend the token again", async () => {
  const w = world(stuck);
  void sharedRefresh(w.deps, "gone");
  await expect(sharedRefresh(w.deps, "gone")).rejects.toBeInstanceOf(GitHubUnavailable);
  expect([w.clock.now, w.calls()]).toEqual([12_000, 1]);
  await expect(sharedRefresh(w.deps, "gone")).rejects.toBeInstanceOf(GitHubUnavailable);
  expect(w.clock.now).toBe(12_000);
});

test("a token that still works is used after a short wait, and an expired one is 503, not signed out", async () => {
  const w = world(stuck);
  for (const [refreshToken, lives] of [
    ["old-works", 60_000],
    ["old-done", -1],
  ] as const) {
    const expiresAt = w.clock.now + lives;
    const session = { login: "ada", accessToken: "a1", csrf: "c", refreshToken, expiresAt };
    const cookie = (await sessionCookie(new Request("https://x.test"), w.deps, session)).split(";")[0]!;
    const request = new Request("https://x.test", { headers: { cookie } });
    void sharedRefresh(w.deps, refreshToken);
    const before = w.clock.now;
    const read = currentSession(request, w.deps);
    if (lives > 0) expect((await read)?.session.accessToken).toBe("a1");
    else await expect(read).rejects.toBeInstanceOf(GitHubUnavailable);
    expect(w.clock.now - before).toBe(lives > 0 ? 500 : 11_000);
  }
});

test("keys of different secrets or uses are kept apart", async () => {
  const made = (bytes: string) => () => importKey(bytes.repeat(32));
  const first = await keyFor("test", "one", made("01"));
  expect(await keyFor("test", "one", made("02"))).toBe(first);
  expect(await keyFor("test", "two", made("02"))).not.toBe(first);
  expect(await keyFor("other", "one", made("02"))).not.toBe(first);
});

test("a card may say what wboard wrote, and only that", () => {
  const logged = spyOn(console, "error").mockImplementation(() => {});
  const ours = [
    new ConfigError("m"),
    new GitHubError("m"),
    new GitHubUnavailable("m"),
    new PresenceError("m"),
    new HostLinkError("m", 409),
  ];
  for (const error of ours) {
    expect(error).toBeInstanceOf(Said);
    expect(ourWords(error, "short")).toBe("m");
  }
  expect(logged).not.toHaveBeenCalled();
  expect(ourWords(new TypeError("runtime text"), "short")).toBe("short");
  expect(logged).toHaveBeenCalledTimes(1);
  const refusal = Anthropic.APIError.generate(400, undefined, "credit balance is too low", new Headers());
  expect(ourWords(refusal, "short")).toContain("credit balance is too low");
  logged.mockRestore();
});
