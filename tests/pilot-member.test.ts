import { afterAll, beforeAll, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import type { DurableObjectState } from "@cloudflare/workers-types";
import type { RunRecord } from "@/core/run.ts";
import { MEMBER_PERMISSIONS } from "@/github/org-member.ts";
import type { PresenceRecord } from "@/presence/types.ts";
import { PresenceObject } from "@/worker/durable-object.ts";
import worker, { type Env } from "@/worker/index.ts";
import { internalFor } from "@/worker/internal.ts";
import { issueSessionToken, sessionTokenKey } from "@/worker/session-token.ts";
import { grantThrough } from "./fixtures/delegation-fixture.ts";
import { fakeApp, testKeys } from "./fixtures/fake-app.ts";
import { memorySql } from "./fixtures/memory-sql.ts";
import { session } from "./fixtures/run-world.ts";

// A run's token carries no GitHub token, so the Worker asks as its App whether the pilot is still in the org (#96).
const ORG = "pilotco";
const SECRET = "ab".repeat(32);
const START = Date.parse("2026-12-27T12:00:00Z");
const MINUTE = 60_000;

const kv = new Map<string, unknown>();
const sql = memorySql();
const state = {
  storage: {
    sql,
    transactionSync: sql.transactionSync,
    kv: { get: (name: string) => kv.get(name), put: (name: string, value: unknown) => kv.set(name, value) },
    setAlarm() {},
    deleteAlarm() {},
  },
  getWebSockets: () => [],
  acceptWebSocket() {},
} as unknown as DurableObjectState;
const presence = new PresenceObject(state, { SESSION_SECRET: SECRET });
const app = { GITHUB_APP_ID: "96", GITHUB_APP_PRIVATE_KEY: testKeys().pkcs8 };
const env: Env = {
  PRESENCE: { getByName: () => presence },
  BOARDS: { getByName: () => presence },
  ORGS: ORG,
  GITHUB_CLIENT_ID: "Iv1.test",
  GITHUB_CLIENT_SECRET: "shh",
  SESSION_SECRET: SECRET,
  ...app,
};

/** membership is GitHub's answer about a login: a status, or the account and state of a 200. */
let membership: number | { id: number; state: string };
let asked: string[] = [];
const github = fakeApp({
  rest: async (url, init) => {
    asked.push(`${new Headers(init.headers).get("authorization")} ${new URL(url).pathname}`);
    if (typeof membership === "number") return new Response("{}", { status: membership });
    return Response.json({ state: membership.state, user: { id: membership.id } });
  },
});
const real = globalThis.fetch;
beforeAll(() => {
  globalThis.fetch = ((url: string, init: RequestInit) => github.fetcher(url, init)) as typeof fetch;
});
afterAll(() => {
  globalThis.fetch = real;
  setSystemTime();
});
beforeEach(() => {
  setSystemTime(START);
  asked = [];
});

let serial = 0;
/** start registers a running cloud run for a pilot of its own, so no test meets another's cached answer. */
async function start(): Promise<{ run: RunRecord; token: string }> {
  const n = ++serial;
  const names = { id: `ws_p${n}`, task: `${ORG}/app#${n}`, delegation: `dlg_p${n}`, intentKey: `p-${n}` };
  const run = session({ ...names, pilot: `ada${n}`, userId: 100 + n, startedAt: START, heartbeatAt: START });
  expect(await grantThrough(presence, ORG, SECRET, run.delegation!, run.task)).toBe(true);
  const internal = internalFor(ORG, presence);
  await internal.reserve(run);
  await internal.update(run.id, { move: { state: "running" } });
  membership = { id: run.userId, state: "active" };
  return { run, token: (await issueSessionToken((await sessionTokenKey(SECRET))!, ORG, run)).token };
}

const send = (token: string, path: string, body?: object, using = env) => {
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const init = body ? { method: "POST", headers, body: JSON.stringify(body) } : { headers };
  return worker.fetch(new Request(`https://board.test/${ORG}${path}`, init), using);
};
const claim = (token: string, args: object, using = env) =>
  send(
    token,
    "/mcp",
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "wboard_claim", arguments: args } },
    using,
  );
const both = async (token: string) => [
  (await send(token, "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" })).status,
  (await send(token, "/v1/messages/waiting")).status,
];

test("a member's run claims its work item as its pilot, whoever the call names", async () => {
  const { run, token } = await start();
  const claimed = await claim(token, { task: run.task, login: "eve", userId: 1 });
  expect(await claimed.text()).toContain(`claimed ${run.task}`);
  const leases = kv.get("records") as PresenceRecord[];
  expect(leases.find((lease) => lease.task === run.task)).toMatchObject({ login: run.pilot, session: run.id });
  expect(asked).toEqual([`bearer ghs_1 /orgs/${ORG}/memberships/${run.pilot}`]);
  expect(github.mints()[0]?.body).toEqual({ repositories: [".github"], permissions: MEMBER_PERMISSIONS });
});

test("removing the pilot from the org cuts a live run's token within five minutes, on both APIs", async () => {
  const { run, token } = await start();
  expect(await both(token)).toEqual([200, 200]);
  membership = 404;
  setSystemTime(START + 5 * MINUTE);
  expect(await both(token)).toEqual([200, 200]);
  expect(asked).toHaveLength(1);
  setSystemTime(START + 5 * MINUTE + 1);
  expect(await both(token)).toEqual([403, 403]);
  const refused = await claim(token, { task: run.task });
  expect(await refused.json()).toEqual({ error: `${run.pilot} is no longer a member of the ${ORG} GitHub org` });
});

test("an invited account, or another account now using the pilot's login, is not the pilot", async () => {
  const invited = await start();
  membership = { id: invited.run.userId, state: "pending" };
  expect(await both(invited.token)).toEqual([403, 403]);
  const renamed = await start();
  membership = { id: 1, state: "active" };
  expect(await both(renamed.token)).toEqual([403, 403]);
});

test("no answer from GitHub lets nobody in, and is not taken for leaving", async () => {
  const { run, token } = await start();
  membership = 500;
  expect(await both(token)).toEqual([503, 503]);
  membership = { id: run.userId, state: "active" };
  setSystemTime(START + MINUTE);
  expect(await both(token)).toEqual([200, 200]);
});

test("an App that cannot mint a token lets nobody in", async () => {
  const { token } = await start();
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  const down = fakeApp({ mintStatus: 422 });
  const before = globalThis.fetch;
  globalThis.fetch = ((url: string, init: RequestInit) => down.fetcher(url, init)) as typeof fetch;
  const other = { ...env, GITHUB_APP_ID: "97" };
  const response = await send(token, "/v1/messages/waiting", undefined, other);
  globalThis.fetch = before;
  warn.mockRestore();
  expect(response.status).toBe(503);
});

test("without the App nothing can check the pilot, so the token works as before", async () => {
  const { token } = await start();
  membership = 404;
  const bare = { ...env, GITHUB_APP_PRIVATE_KEY: undefined };
  expect((await send(token, "/v1/messages/waiting", undefined, bare)).status).toBe(200);
  expect(asked).toEqual([]);
});
