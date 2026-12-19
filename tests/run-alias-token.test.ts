import { expect, test } from "bun:test";
import type { DurableObjectState } from "@cloudflare/workers-types";
import type { RunRecord } from "@/core/run.ts";
import { createHosted } from "@/hosted/index.ts";
import { PresenceObject } from "@/worker/durable-object.ts";
import { internalFor } from "@/worker/internal.ts";
import { type PresenceStub, routeToOrg } from "@/worker/route.ts";
import { sessionTokenIssuer, sessionTokenKey } from "@/worker/session-token.ts";
import { FakeAdapter } from "./fixtures/fake-adapter.ts";
import { grantThrough } from "./fixtures/delegation-fixture.ts";
import { memorySql } from "./fixtures/memory-sql.ts";

const SECRET = "ef".repeat(32);
const orgs = new Set(["acme", "other"]);
const key = (await sessionTokenKey(SECRET))!;

const objects = new Map<string, PresenceObject>();
const presence = (org: string): PresenceStub => {
  if (!objects.has(org)) {
    const sql = memorySql();
    const kv = new Map<string, unknown>();
    const storage = {
      sql,
      transactionSync: sql.transactionSync,
      kv: { get: (name: string) => kv.get(name), put: (name: string, value: unknown) => kv.set(name, value) },
      setAlarm() {},
      deleteAlarm() {},
    };
    const state = { storage, getWebSockets: () => [], acceptWebSocket() {} } as unknown as DurableObjectState;
    objects.set(org, new PresenceObject(state, { SESSION_SECRET: SECRET }));
  }
  return objects.get(org)!;
};
const env = { GITHUB_CLIENT_ID: "Iv1.test", GITHUB_CLIENT_SECRET: "shh", SESSION_SECRET: SECRET };
const hosted = await createHosted(env, orgs, presence, presence);
const get = (token: string, path: string) =>
  routeToOrg(
    new Request(`https://board.test${path}`, { headers: { authorization: `Bearer ${token}` } }),
    orgs,
    (org, inner) => presence(org).fetch(inner),
    hosted,
  );

test("a session token reads /v1/runs and /v1/sessions alike, and another org's token is refused on both", async () => {
  const now = Date.now();
  const record: RunRecord = {
    id: "ws_alias",
    task: "acme/app#1",
    userId: 42,
    pilot: "ada",
    githubActor: "ada",
    adapter: "fake",
    kind: "cloud",
    harness: "claude",
    model: "m",
    payer: "org",
    nativeId: "fake_1",
    state: "starting",
    capabilities: new FakeAdapter().capabilities,
    budgetCents: 500,
    delegation: "dlg_alias",
    intentKey: "intent-alias",
    attempts: [],
    startedAt: now,
    heartbeatAt: now,
  };
  expect(await grantThrough(presence("acme"), "acme", SECRET, "dlg_alias", record.task)).toBe(true);
  const internal = internalFor("acme", presence("acme"));
  await internal.reserve(record);
  await internal.update(record.id, { move: { state: "running" } });
  const token = (await sessionTokenIssuer(key, "acme")(record)).token;
  const [runs, sessions] = [await get(token, "/acme/v1/runs"), await get(token, "/acme/v1/sessions")];
  expect([runs.status, sessions.status]).toEqual([200, 200]);
  const body = (await runs.json()) as { id: string }[];
  expect(body.map((run) => run.id)).toEqual(["ws_alias"]);
  expect(await sessions.json()).toEqual(body);
  const foreign = (await sessionTokenIssuer(key, "other")(record)).token;
  for (const path of ["/acme/v1/runs", "/acme/v1/sessions"]) {
    expect((await get(foreign, path)).status).toBeGreaterThan(399);
  }
});
