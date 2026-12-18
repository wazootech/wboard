import { describe, expect, test } from "bun:test";
import type { DurableObjectState } from "@cloudflare/workers-types";
import type { ProfileId } from "@/core/profile.ts";
import type { MessageRecord } from "@/core/message.ts";
import type { SessionRecord } from "@/core/session.ts";
import { createHosted } from "@/hosted/index.ts";
import { SESSION_TOOLS } from "@/hosted/mcp-session.ts";
import { SESSION_HEADER } from "@/presence/messages.ts";
import type { PresenceRecord } from "@/presence/types.ts";
import { MessageStore } from "@/worker/messages.ts";
import { DELEGATIONS_PATH } from "@/worker/delegations-route.ts";
import { PresenceObject } from "@/worker/durable-object.ts";
import { internalFor } from "@/worker/internal.ts";
import { ORG_HEADER, type PresenceStub, routeToOrg } from "@/worker/route.ts";
import { CLAIM_HEADER } from "@/worker/session-access.ts";
import {
  issueSessionToken,
  openSessionToken,
  SESSION_TOKEN_MS,
  sessionTokenIssuer,
  sessionTokenKey,
} from "@/worker/session-token.ts";
import { FakeAdapter } from "./fixtures/fake-adapter.ts";
import { ADA, signedDelegation } from "./fixtures/delegation-fixture.ts";
import { memorySql } from "./fixtures/memory-sql.ts";

const SECRET = "ef".repeat(32);
const H = "https://board.test";
const orgs = new Set(["acme", "other"]);
const key = (await sessionTokenKey(SECRET))!;

/** fakeState is the part of a Durable Object's state a PresenceObject uses, in memory and with no sockets. */
function fakeState(kv: Map<string, unknown>, sql = memorySql()): DurableObjectState {
  const storage = {
    sql,
    transactionSync: sql.transactionSync,
    kv: { get: (name: string) => kv.get(name), put: (name: string, value: unknown) => kv.set(name, value) },
    setAlarm() {},
    deleteAlarm() {},
  };
  return { storage, getWebSockets: () => [], acceptWebSocket() {} } as unknown as DurableObjectState;
}

const objects = new Map<string, PresenceObject>();
const storage = new Map<string, Map<string, unknown>>();
const presence = (org: string): PresenceStub => {
  if (!objects.has(org)) {
    storage.set(org, new Map());
    objects.set(org, new PresenceObject(fakeState(storage.get(org)!), { SESSION_SECRET: SECRET }));
  }
  return objects.get(org)!;
};
/** leases reads the leases an org's PresenceObject saved. */
const leases = (org: string) => (storage.get(org)?.get("records") ?? []) as PresenceRecord[];
const env = { GITHUB_CLIENT_ID: "Iv1.test", GITHUB_CLIENT_SECRET: "shh", SESSION_SECRET: SECRET };
const hosted = await createHosted(env, orgs, presence, presence);
const send = (request: Request) => routeToOrg(request, orgs, (org, inner) => presence(org).fetch(inner), hosted);

let serial = 0;
/** register adds a running cloud session to an org's registry, as a cloud Start does. */
async function register(org: string, over: Partial<SessionRecord> = {}): Promise<SessionRecord> {
  const n = ++serial;
  const record: SessionRecord = {
    id: `ws_t${n}`,
    task: `acme/app#${n}`,
    userId: 42,
    pilot: "ada",
    adapter: "fake",
    harness: "claude",
    model: "model-a",
    payer: "org",
    nativeId: `fake_${n}`,
    githubActor: "ada",
    state: "starting",
    capabilities: new FakeAdapter().capabilities,
    budgetCents: 500,
    delegation: `dlg_t${n}`,
    intentKey: `intent-${n}`,
    startedAt: Date.now(),
    heartbeatAt: Date.now(),
    ...over,
  };
  // A run needs a granted delegation for its task (#265).
  const grant = signedDelegation(SECRET, org, `dlg_t${n}`, record.task);
  const granted = await presence(org).fetch(
    new Request(`https://presence.internal${DELEGATIONS_PATH}`, {
      method: "POST",
      headers: { [ORG_HEADER]: org },
      body: JSON.stringify({ delegation: grant, by: ADA }),
    }),
  );
  expect(granted.status).toBe(200);
  const internal = internalFor(org, presence(org));
  await internal.reserve(record);
  return (await internal.update(record.id, { move: { state: "running" } }))!;
}

const tokenFor = async (record: SessionRecord, org = "acme") => (await sessionTokenIssuer(key, org)(record)).token;

function api(token: string, path: string, init: { method?: string; body?: unknown; session?: string } = {}) {
  const headers: Record<string, string> = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  if (init.session) headers[SESSION_HEADER] = init.session;
  const body = init.body === undefined ? undefined : JSON.stringify(init.body);
  return send(new Request(`${H}${path}`, { method: init.method ?? "GET", headers, body }));
}

const note = (idempotencyKey: string) => ({
  to: { kind: "person", id: "ada" },
  kind: "note",
  body: "hi",
  idempotencyKey,
});

/** ToolList is a `tools/list` result. */
interface ToolList {
  tools: { name: string }[];
}

let rpcId = 0;
async function rpc(token: string, method: string, params: object = {}, org = "acme") {
  const response = await api(token, `/${org}/mcp`, {
    method: "POST",
    body: { jsonrpc: "2.0", id: ++rpcId, method, params },
  });
  return { status: response.status, body: (await response.json().catch(() => null)) as Record<string, unknown> | null };
}

const callTool = async (token: string, name: string, args: object) => {
  const { body } = await rpc(token, "tools/call", { name, arguments: args });
  return body?.result as { content: { text: string }[]; isError?: boolean };
};

describe("issuing", () => {
  test("a token opens to its org, session, task, and pilot, and expires after SESSION_TOKEN_MS", async () => {
    const record = await register("acme");
    const issued = await issueSessionToken(key, "acme", record, 1_000);
    expect(issued.expiresAt).toBe(1_000 + SESSION_TOKEN_MS);
    const claim = await openSessionToken(key, issued.token, 2_000);
    expect(claim).toEqual({
      org: "acme",
      session: record.id,
      task: record.task,
      login: "ada",
      userId: 42,
      exp: issued.expiresAt,
    });
    expect(await openSessionToken(key, issued.token, issued.expiresAt)).toBeUndefined();
    const other = (await sessionTokenKey("12".repeat(32)))!;
    expect(await openSessionToken(other, issued.token, 2_000)).toBeUndefined();
  });

  test("an ended session gets no token", async () => {
    const record = await register("acme", {});
    expect(issueSessionToken(key, "acme", { ...record, state: "completed" })).rejects.toThrow("has ended");
  });
});

describe("the message API", () => {
  test("a valid token sends as the session and reads its inbox", async () => {
    const record = await register("acme");
    const token = await tokenFor(record);
    const sent = await api(token, "/acme/v1/messages", { method: "POST", body: note("a1") });
    expect(sent.status).toBe(201);
    expect(((await sent.json()) as MessageRecord).from).toEqual({ kind: "session", id: record.id });
    const sessions = (await (await api(token, "/acme/v1/sessions")).json()) as { id: string }[];
    expect(sessions.some((session) => session.id === record.id)).toBe(true);
    expect((await api(token, "/acme/v1/messages/waiting")).status).toBe(200);
  });

  test("a token for session X can't act as session Y", async () => {
    const x = await register("acme");
    const y = await register("acme");
    const token = await tokenFor(x);
    const sent = await api(token, "/acme/v1/messages", { method: "POST", body: note("xy"), session: y.id });
    expect(((await sent.json()) as MessageRecord).from).toEqual({ kind: "session", id: x.id });
  });

  test("a token for org A is refused on org B", async () => {
    const record = await register("acme");
    const token = await tokenFor(record);
    expect((await api(token, "/other/v1/messages", { method: "POST", body: note("b1") })).status).toBe(401);
    expect((await rpc(token, "tools/list", {}, "other")).status).toBe(401);
  });

  test("an expired token is refused", async () => {
    const record = await register("acme");
    const old = await issueSessionToken(key, "acme", record, Date.now() - SESSION_TOKEN_MS - 1);
    expect((await api(old.token, "/acme/v1/messages/waiting")).status).toBe(401);
    expect((await rpc(old.token, "tools/list")).status).toBe(401);
  });

  test("a token stops working once its session is final, or its task is released", async () => {
    const done = await register("acme");
    const token = await tokenFor(done);
    expect((await api(token, "/acme/v1/messages/waiting")).status).toBe(200);
    await internalFor("acme", presence("acme")).update(done.id, { move: { state: "stopped", endedBy: "stop" } });
    expect((await api(token, "/acme/v1/messages/waiting")).status).toBe(401);
    expect((await rpc(token, "tools/list")).status).toBe(401);

    const held = await register("acme");
    const heldToken = await tokenFor(held);
    expect((await callTool(heldToken, "wboard_claim", { task: held.task })).isError).toBeUndefined();
    await internalFor("acme", presence("acme")).lease("release", { task: held.task, session: held.id });
    expect((await api(heldToken, "/acme/v1/messages/waiting")).status).toBe(401);
  });

  test("a token for a session another pilot's record now names is refused", async () => {
    const record = await register("acme");
    const forged = await issueSessionToken(key, "acme", { ...record, pilot: "eve" });
    expect((await api(forged.token, "/acme/v1/messages/waiting")).status).toBe(401);
  });
});

describe("what a token can't reach", () => {
  test("settings, the vault, bindings, the dashboard, and the presence API refuse it", async () => {
    const record = await register("acme");
    const token = await tokenFor(record);
    for (const path of ["/acme/", "/acme/settings", "/acme/api/settings", "/acme/v1/presence", "/acme/v1/whoami"]) {
      expect([403, 404]).toContain((await api(token, path)).status);
    }
    for (const inner of ["vault/anthropic/42", "sessions/?live", "spend/sessions", "as-session/check"]) {
      expect([403, 404]).toContain((await api(token, `/acme/internal/${inner}`)).status);
    }
    const release = await api(token, `/acme/v1/presence/acme/app/${record.task.split("#")[1]}`, { method: "DELETE" });
    expect(release.status).toBe(403);
  });

  test("a claim header from outside is never trusted", async () => {
    const record = await register("acme");
    const claim = JSON.stringify({ session: record.id, task: record.task, login: "ada" });
    const request = new Request(`${H}/acme/internal/as-session/check`, { headers: { [CLAIM_HEADER]: claim } });
    expect((await send(request)).status).toBe(404);
  });
});

describe("the MCP connector", () => {
  test("lists the messaging tools and claim and update, and nothing else", async () => {
    const token = await tokenFor(await register("acme"));
    const init = await rpc(token, "initialize", { clientInfo: { name: "claude" } });
    expect(init.status).toBe(200);
    const listed = await rpc(token, "tools/list");
    const result = listed.body?.result as ToolList | undefined;
    const names = (result?.tools ?? []).map((tool) => tool.name);
    expect(new Set(names)).toEqual(new Set(SESSION_TOOLS));
    for (const name of ["wboard_inbox", "wboard_send", "wboard_ack", "wboard_sessions"]) expect(names).toContain(name);
  });

  test("tools act as the session, and claim only its own task", async () => {
    const record = await register("acme", { url: "https://claude.ai/code/session_abc" });
    const token = await tokenFor(record);
    const sent = await callTool(token, "wboard_send", { to: "person:ada", body: "from the cloud" });
    expect(sent.content[0]?.text).toContain(`as session:${record.id}`);
    const claimed = await callTool(token, "wboard_update", { task: record.task, note: "working" });
    expect(claimed.isError).toBeUndefined();
    expect(leases("acme").find((lease) => lease.task === record.task)).toMatchObject({
      login: "ada",
      session: record.id,
      machine: "cloud",
      url: record.url,
    });
    const other = await callTool(token, "wboard_claim", { task: "acme/app#999" });
    expect(other.isError).toBe(true);
    expect(other.content[0]?.text).toContain("403");
  });
});

describe("the person's profile", () => {
  const kvOf = (org: string) => storage.get(org)!;

  test("a session token request mints its pilot's profile, and leaves a newer stored login alone", async () => {
    const record = await register("acme", { userId: 77, pilot: "grace" });
    const token = await tokenFor(record);
    expect((await api(token, "/acme/v1/messages/waiting")).status).toBe(200);
    const id = kvOf("acme").get("github-profile:77") as string;
    expect(id).toMatch(/^prof_/);
    expect(kvOf("acme").get(`profile:${id}`)).toMatchObject({ github: { accountId: 77, login: "grace" } });

    const renamed = {
      ...(kvOf("acme").get(`profile:${id}`) as object),
      github: { accountId: 77, login: "grace-h", linkedAt: 1 },
    };
    kvOf("acme").set(`profile:${id}`, renamed);
    expect((await api(token, "/acme/v1/messages/waiting")).status).toBe(200);
    expect(kvOf("acme").get(`profile:${id}`)).toEqual(renamed);
    expect(kvOf("acme").get("github-profile:77")).toBe(id);
  });

  test("a verified GitHub token mints the profile and refreshes a renamed login", async () => {
    let login = "linus";
    const real = globalThis.fetch;
    globalThis.fetch = (async (url: string) =>
      String(url).endsWith("/user")
        ? Response.json({ login, id: 88 })
        : new Response(null, { status: 204 })) as typeof fetch;
    try {
      presence("other");
      const waiting = () =>
        send(new Request(`${H}/other/v1/messages/waiting`, { headers: { authorization: `Bearer gh-${login}` } }));
      expect((await waiting()).status).toBe(200);
      const id = kvOf("other").get("github-profile:88") as string;
      expect(kvOf("other").get(`profile:${id}`)).toMatchObject({ github: { accountId: 88, login: "linus" } });

      login = "linus-t";
      expect((await waiting()).status).toBe(200);
      expect(kvOf("other").get("github-profile:88")).toBe(id);
      expect(kvOf("other").get(`profile:${id}`)).toMatchObject({ github: { accountId: 88, login: "linus-t" } });
    } finally {
      globalThis.fetch = real;
    }
  });
});

describe("keys on the verified account", () => {
  const kvOf = (org: string) => storage.get(org)!;

  test("a lease a session token claims holds its pilot's profile, whoever the stored login now names", async () => {
    const record = await register("acme", { userId: 91, pilot: "heidi" });
    // Another account verified under the same login since: the login must not choose the lease's profile.
    kvOf("acme").set("user:heidi", 92);
    const token = await tokenFor(record);
    expect((await callTool(token, "wboard_claim", { task: record.task })).isError).toBeUndefined();
    const held = leases("acme").find((lease) => lease.task === record.task);
    expect(held?.profile).toBe(kvOf("acme").get("github-profile:91") as ProfileId);
    expect(held?.profile).not.toBe(kvOf("acme").get("github-profile:92"));
  });

  test("a legacy message is adopted once, on the owning account's first verified request", async () => {
    const sql = memorySql();
    const kv = new Map<string, unknown>();
    let n = 0;
    const legacy = new MessageStore(
      sql,
      () => 1,
      () => `msg_${++n}`,
    );
    const person = (id: string) => ({ kind: "person" as const, id });
    const draft = { kind: "note", body: "hi", idempotencyKey: "k" };
    legacy.send({ ...draft, from: person("grace"), to: person("ada") }, { from: [3], to: [93] });
    const object = new PresenceObject(fakeState(kv, sql));
    const real = globalThis.fetch;
    globalThis.fetch = (async (url: string) =>
      String(url).endsWith("/user")
        ? Response.json({ login: "ada", id: 93 })
        : new Response(null, { status: 204 })) as typeof fetch;
    try {
      const waiting = () =>
        object.fetch(
          new Request("https://p.test/v1/messages/waiting", {
            headers: { authorization: "Bearer gh-ada", "x-wboard-org": "x" },
          }),
        );
      expect((await waiting()).status).toBe(200);
      const profile = kv.get("github-profile:93") as ProfileId;
      expect(legacy.get("msg_1")).toMatchObject({ to: person(profile), owners: { from: [3], to: [profile] } });
      expect(kv.get(`adopted:${profile}`)).toBe(true);
      // A record that turns up legacy-keyed later is left alone: adoption ran once.
      legacy.send(
        { ...draft, idempotencyKey: "k2", from: person("grace"), to: person("ada") },
        { from: [3], to: [93] },
      );
      expect((await waiting()).status).toBe(200);
      expect(legacy.get("msg_2")!.to).toEqual(person("ada"));
      expect(legacy.get("msg_2")!.owners!.to).toEqual([93]);
    } finally {
      globalThis.fetch = real;
    }
  });
});
