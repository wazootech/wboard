import { expect, test } from "bun:test";
import type { DurableObjectState } from "@cloudflare/workers-types";
import { delegationActions } from "@/hosted/delegation-actions.ts";
import { handleDelegationApi } from "@/web/delegation-routes.ts";
import { PresenceObject } from "@/worker/durable-object.ts";
import { profileFor } from "@/worker/profile.ts";
import { AS_SESSION_PATH, CLAIM_HEADER, handleSessionAccess } from "@/worker/session-access.ts";
import { internalFor } from "@/worker/internal.ts";
import { grantThrough } from "./fixtures/delegation-fixture.ts";
import { memorySql } from "./fixtures/memory-sql.ts";
import { session } from "./fixtures/run-world.ts";

const SECRET = "ef".repeat(32);

const sql = memorySql();
const kv = new Map<string, unknown>();
const storage = {
  sql,
  transactionSync: sql.transactionSync,
  kv: {
    get: <T>(k: string) => kv.get(k) as T | undefined,
    put: (k: string, v: unknown) => void kv.set(k, v),
    delete: (k: string) => kv.delete(k),
  },
  setAlarm() {},
  deleteAlarm() {},
};
const state = { storage, getWebSockets: () => [] } as unknown as DurableObjectState;
const presence = new PresenceObject(state, { SESSION_SECRET: SECRET });
await grantThrough(presence, "acme", SECRET, "dlg_web", "acme/app#7");
// Both people have signed in to this board before.
profileFor(storage.kv, { login: "ada", userId: 42 });
profileFor(storage.kv, { login: "bob", userId: 7 });

/** post sends a change to the web API as the account `userId`, whose role in the org is `role`. */
async function post(path: string, body: unknown, { userId = 42, role = "admin", allowed = true } = {}) {
  const actions = delegationActions({
    org: "acme",
    presence,
    session: { login: "someone", userId, accessToken: "t" },
    fetch: async () => Response.json({ role, state: "active" }),
    adapters: [],
  });
  const request = new Request(`https://board.test${path}`, { method: "POST", body: JSON.stringify(body) });
  return (await handleDelegationApi(request, actions, () => allowed))!.status;
}

const narrow = (id: string, to: number) =>
  [`/api/delegations/${id}/narrow`, { term: "budgetCeilingCents", to }] as const;

test("the web refuses a widening, a foreign page, another person, an unknown ID and an empty reason", async () => {
  expect(await post(...narrow("dlg_web", 1_000_000))).toBe(409);
  expect(await post(...narrow("dlg_web", 100), { allowed: false })).toBe(403);
  expect(await post(...narrow("dlg_web", 100), { userId: 7, role: "member" })).toBe(403);
  expect(await post(...narrow("dlg_none", 100))).toBe(404);
  expect(await post("/api/delegations/dlg_web/retract", { reason: "  " })).toBe(400);
  // Stop from a card (#537) is this retraction: another member may not.
  expect(await post("/api/delegations/dlg_web/retract", { reason: "stop" }, { userId: 7, role: "member" })).toBe(403);
  expect(await post(...narrow("dlg_web", 100))).toBe(200);
});

test("a session token reads its own delegation only, by ID and through a work item", async () => {
  const record = session({ delegation: "dlg_mine" });
  const answer = [{ id: "dlg_mine" }, { id: "dlg_theirs" }];
  const read = async (query: string) => {
    const headers = { [CLAIM_HEADER]: JSON.stringify({ session: record.id, task: record.task, login: record.pilot }) };
    const request = new Request(`https://presence.internal${AS_SESSION_PATH}/v1/delegations${query}`, { headers });
    const response = await handleSessionAccess(request, {
      session: () => record,
      messagesApi: async () => Response.json(answer),
      presence: async () => new Response(null),
    });
    return { status: response.status, body: await response.json() };
  };
  expect((await read("?id=dlg_theirs")).status).toBe(403);
  expect((await read("?task=acme/app%238")).status).toBe(403);
  expect((await read(`?task=${encodeURIComponent(record.task)}`)).body).toEqual([{ id: "dlg_mine" }]);
});

test("the answer to a retraction carries how many runs ended and why one is still live", async () => {
  const actions = delegationActions({
    org: "acme",
    presence,
    session: { login: "ada", userId: 42, accessToken: "t" },
    fetch: async () => Response.json({ role: "admin", state: "active" }),
    adapters: [],
  });
  await grantThrough(presence, "acme", SECRET, "dlg_stop", "acme/app#8");
  const run = session({
    id: "ws_stop",
    task: "acme/app#8",
    delegation: "dlg_stop",
    nativeId: "n_1",
    state: "starting",
  });
  expect((await internalFor("acme", presence).reserve(run)).kind).toBe("new");
  expect(await actions.retract("dlg_stop", "stop")).toMatchObject({
    ended: 0,
    unstopped: ["no backend configured here can stop it"],
  });
});
