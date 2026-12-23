import Anthropic from "@anthropic-ai/sdk";
import { expect, spyOn, test } from "bun:test";
import { ourWords } from "@/backend/our-words.ts";
import { GitHubApp, newAppCache } from "@/github/app-token.ts";
import { deriveKey } from "@/hosted/crypto.ts";
import { createHosted } from "@/hosted/index.ts";
import { mintToken } from "@/hosted/mcp-tokens.ts";
import { sharedRefresh } from "@/hosted/session.ts";
import { GitHubUnavailable } from "@/presence/unavailable.ts";
import { handleDelegationApi } from "@/web/delegation-routes.ts";
import { handleRunApi } from "@/web/run-routes.ts";
import { reserveStart } from "@/worker/reserve.ts";
import type { PresenceStub } from "@/worker/route.ts";
import { handleStartGrant } from "@/worker/start-grant-route.ts";
import { fakeApp, testKeys } from "./fixtures/fake-app.ts";
import { session, world } from "./fixtures/run-world.ts";

const RAW = "SQLITE_ERROR: no such table: sessions at org_123";
const broken = () => {
  throw new Error(RAW);
};

/** quietly runs `work` and returns its result with what it logged. */
async function quietly<T>(work: () => T | Promise<T>): Promise<[T, string]> {
  const logged = spyOn(console, "error").mockImplementation(() => {});
  try {
    const result = await work();
    return [result, logged.mock.calls.flat().join("\n")];
  } finally {
    logged.mockRestore();
  }
}

test("a storage error in a Start stays in the log, and the person is told what to do", async () => {
  const stores = { sessions: { byIntent: broken } } as never;
  const body = JSON.stringify({ run: session(), models: ["model-a"] });
  const request = new Request("https://p/internal/delegations/start", { method: "POST", body });
  const [answer, log] = await quietly(async () => (await handleStartGrant(request, stores, {}, "acme")).json());
  expect(JSON.stringify(answer)).not.toContain("SQLITE");
  expect(answer).toEqual({ error: expect.stringContaining("try again") });
  expect(log).toContain(RAW);

  const { sessions } = world();
  sessions.admit = broken;
  const [reserved] = await quietly(() => reserveStart(sessions, session()));
  expect(reserved.kind).toBe("refused");
  expect(JSON.stringify(reserved)).not.toContain("SQLITE");
});

test("the web API hides a runtime error from runs and delegations", async () => {
  const failing = () => Promise.reject(new Error(RAW));
  const post = (path: string, body: object) =>
    new Request(`https://board.test${path}`, { method: "POST", body: JSON.stringify(body) });
  const [answers] = await quietly(async () => {
    const run = await handleRunApi(post("/api/runs/ws_1/recapture", {}), { recapture: failing }, () => true);
    const request = post("/api/delegations/d/retract", { reason: "stop" });
    const delegation = await handleDelegationApi(request, { retract: failing } as never, () => true);
    return [await run!.text(), await delegation!.text()];
  });
  for (const text of answers) {
    expect(text).not.toContain("SQLITE");
    expect(text).toContain("try again");
  }
});

test("Anthropic's text never reaches a card, and a log line never holds a credential", async () => {
  const api = (status: number) => Anthropic.APIError.generate(status, undefined, "org_123 is limited", new Headers());
  for (const [status, words] of [
    [429, "rate limit"],
    [503, "having trouble"],
    [418, "refused the request"],
  ] as const) {
    const [said, log] = await quietly(() => ourWords(api(status), "short"));
    expect(said).toContain(words);
    expect(said).toContain(`HTTP ${status}`);
    expect(said).not.toContain("org_123");
    expect(log).toContain("org_123");
  }
  const [lost] = await quietly(() => ourWords(new Anthropic.APIConnectionError({ message: RAW }), "short"));
  expect(lost).toBe("Anthropic could not be reached; try again in a few minutes");
  const leaky = new Error(`Authorization: Bearer ${"x".repeat(8)} refused`);
  const [, log] = await quietly(() => ourWords(leaky, "short"));
  expect(log).toContain("[redacted]");
});

const SECRET = "ef".repeat(32);

test("the Worker keeps a connector's GitHub renewal alive past its request", async () => {
  const kept: Promise<unknown>[] = [];
  const env = { GITHUB_CLIENT_ID: "id", GITHUB_CLIENT_SECRET: "s", SESSION_SECRET: SECRET };
  const stub = () => ({}) as PresenceStub;
  const hosted = await createHosted(env, new Set(["acme"]), stub, stub, (work) => void kept.push(work));
  const key = (await deriveKey(SECRET, "wboard mcp"))!;
  const grant = { login: "ada", userId: 42, org: "acme", accessToken: "a1", refreshToken: "r-waituntil" };
  const opened = { grant: { ...grant, expiresAt: Date.now() + 1000 }, client: "c1" };
  const { token } = await mintToken(key, "refresh", Date.now(), opened);
  const form = new URLSearchParams({ grant_type: "refresh_token", refresh_token: token, client_id: "c1" });
  const answer = Response.json({ access_token: "a2", refresh_token: "r2", expires_in: 28_800 });
  const github = spyOn(globalThis, "fetch").mockImplementation((async () => answer) as unknown as typeof fetch);
  try {
    await hosted.auth(new Request("https://board.test/auth/mcp/token", { method: "POST", body: form.toString() }));
    expect(kept).toHaveLength(1);
  } finally {
    github.mockRestore();
  }
});

test("a client error from GitHub with no `error` field is no answer, not a refusal", async () => {
  const app = { clientId: "id", clientSecret: "s" } as never;
  const fetch = async () => Response.json({}, { status: 400 });
  const deps = { app, fetch, now: Date.now, pause: async () => {} };
  await expect(sharedRefresh(deps, "bare-400")).rejects.toBeInstanceOf(GitHubUnavailable);
});

test("a failed mint looks the App's installation up again, since it may have been reinstalled", async () => {
  const fake = fakeApp({ mintStatus: 422 });
  const app = new GitHubApp({ appId: "1", privateKey: testKeys().pkcs1, fetch: fake.fetcher }, newAppCache());
  const [warned, read] = [spyOn(console, "warn").mockImplementation(() => {}), { org: "acme", repo: "app" }];
  const mint = () => app.token({ ...read, permissions: { contents: "read" } }).catch(() => {});
  await mint();
  await mint();
  warned.mockRestore();
  expect(fake.calls.filter((call) => call.method === "GET")).toHaveLength(2);
});
