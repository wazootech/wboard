import { afterAll, expect, spyOn, test } from "bun:test";
import type { DurableObjectState } from "@cloudflare/workers-types";
import { cloudStart } from "@/hosted/cloud-start.ts";
import { sessionTools } from "@/hosted/mcp-session.ts";
import { hostedTools, newSessionId } from "@/hosted/mcp-tools.ts";
import type { OAuthApp } from "@/hosted/oauth.ts";
import type { Tool } from "@/mcp/protocol.ts";
import { createPresenceClient } from "@/presence/client.ts";
import { createMessageClient } from "@/presence/messages.ts";
import { humanMessage } from "@/web/human-message.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { PresenceObject } from "@/worker/durable-object.ts";
import { internalFor } from "@/worker/internal.ts";
import { messagesFor } from "@/worker/message-access.ts";
import { MessageStore } from "@/worker/messages.ts";
import { ORG_HEADER } from "@/worker/route.ts";
import { sessionTokenIssuer, sessionTokenKey } from "@/worker/session-token.ts";
import { FakeAdapter } from "./fixtures/fake-adapter.ts";
import { memorySql } from "./fixtures/memory-sql.ts";

/**
 * A rehearsal of #156: ada's org-paid cloud session and bob's personal routine session work on two items, talk, are
 * steered by a person, and finish. Everything is wboard's own code except GitHub and the Claude backend.
 */

const ORG = "loopco";
const SECRET = "ab".repeat(32);
const ADA = { login: "ada", id: 42 };
const BOB = { login: "bob", id: 43 };
const PEOPLE: Record<string, typeof ADA> = { "t-ada": ADA, "t-bob": BOB };
const CLOUD_TASK = `${ORG}/app#1`;
const ROUTINE_TASK = `${ORG}/app#2`;

/** github answers who a token names and whether they are a member. */
const github = spyOn(globalThis, "fetch").mockImplementation((async (input: unknown, init?: RequestInit) => {
  const request = new Request(input as string, init);
  const { pathname } = new URL(request.url);
  const who = PEOPLE[/^bearer (\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1] ?? ""];
  if (pathname === "/user") return who ? Response.json(who) : new Response(null, { status: 401 });
  if (pathname.startsWith(`/orgs/${ORG}/members/`)) return new Response(null, { status: 204 });
  return new Response("unexpected", { status: 404 });
}) as unknown as typeof fetch);
afterAll(() => github.mockRestore());

/** org is one org's real presence object, held in memory. */
function org() {
  const kv = new Map<string, unknown>();
  const sql = memorySql();
  const storage = {
    sql,
    transactionSync: sql.transactionSync,
    kv: { get: (name: string) => kv.get(name), put: (name: string, value: unknown) => kv.set(name, value) },
    setAlarm() {},
    deleteAlarm() {},
  };
  const state = { storage, getWebSockets: () => [], acceptWebSocket() {} } as unknown as DurableObjectState;
  const stub = new PresenceObject(state, { SESSION_SECRET: SECRET });
  const fetcher = (input: string, init: RequestInit) => {
    const request = new Request(input, init);
    request.headers.set(ORG_HEADER, ORG);
    return stub.fetch(request);
  };
  return { stub, fetcher, messages: new MessageStore(sql) };
}

const use = (tools: Tool[], name: string, args: Record<string, unknown> = {}) =>
  tools.find((tool) => tool.name === name)!.run(args);
const messageId = (sent: string) => /msg_[\w-]+/.exec(sent)![0];

test("two people's sessions, one org-paid and one routine, talk, are steered, and finish", async () => {
  const { stub, fetcher, messages } = org();
  const internal = internalFor(ORG, stub);
  const adapter = new FakeAdapter();
  const key = (await sessionTokenKey(SECRET))!;
  const sync = () => syncOrg({ adapter, internal, messages: messagesFor(ORG, stub), now: Date.now });
  const board = createPresenceClient("https://p.test", "t-ada", fetcher as never);

  // ada starts a cloud session that the org pays for.
  const session = { login: "ada", userId: ADA.id, csrf: "c", accessToken: "t-ada", expiresAt: Date.now() + 1e6 };
  const models = async () => ({ models: [{ id: "claude-sonnet-5-5", name: "Sonnet" }] });
  const tools = { url: `https://board.test/${ORG}/mcp`, issue: sessionTokenIssuer(key, ORG) };
  await cloudStart(
    { session, adapter, internal, presence: board, models, now: Date.now, tools },
    CLOUD_TASK,
    "claude-sonnet-5-5",
    "org",
  );
  const [run] = await internal.live();
  const native = adapter.sessions.get("fake_1")!;
  const app = { sessionKey: key } as OAuthApp;
  const cloud = (await sessionTools(ORG, native.spec.tools!.token, app, {
    presence: () => stub,
    now: Date.now,
  })) as Tool[];

  // bob's routine connects through the claude.ai connector and claims another item.
  const connected = { id: newSessionId({ harness: "claude-code", agent: "claude" }), names: {} };
  const grant = { login: "bob", userId: BOB.id, org: ORG, accessToken: "t-bob" };
  const routine = hostedTools(grant, connected, { presence: () => stub, boards: () => stub, fetch });
  await use(routine, "wboard_claim", { task: ROUTINE_TASK, payer: "personal" });
  expect((await board.list()).map(({ login, task }) => `${login} ${task}`).toSorted()).toEqual([
    `ada ${CLOUD_TASK}`,
    `bob ${ROUTINE_TASK}`,
  ]);

  // The routine's payer is what it reports. A run cannot report over the payer wboard recorded.
  await use(cloud, "wboard_claim", { task: CLOUD_TASK, payer: "personal" });
  const held = new Map((await board.list()).map((record) => [record.login, record]));
  expect(held.get("bob")).toMatchObject({ payer: "personal" });
  expect(held.get("bob")).not.toHaveProperty("run");
  expect(held.get("ada")).toMatchObject({ run: true });
  expect(held.get("ada")).not.toHaveProperty("payer");

  // The cloud session asks; the routine reads it, answers, and acknowledges it.
  const asked = messageId(await use(cloud, "wboard_send", { to: `task:${ROUTINE_TASK}`, body: "Which API version?" }));
  expect(await use(routine, "wboard_inbox")).toContain("Which API version?");
  const answer = { to: `run:${run!.id}`, body: "Version 2.", reply_to: asked };
  const replied = messageId(await use(routine, "wboard_send", answer));
  await use(routine, "wboard_ack", { id: asked });
  await sync();
  expect(native.inbox).toHaveLength(1);
  expect(native.inbox[0]).toContain("Version 2.");
  expect(messages.get(replied)!.state).toBe("pushed");
  await use(cloud, "wboard_ack", { id: replied });

  // ada steers both sessions from their cards.
  const card = humanMessage(createMessageClient("https://p.test", "t-ada", "", fetcher as never));
  await card({ task: CLOUD_TASK, body: "Keep it small.", key: "steer-1" });
  await card({ task: ROUTINE_TASK, body: "Skip the docs.", key: "steer-2" });
  await sync();
  expect(native.inbox[1]).toContain("This is from the person you work for");
  const inbox = await use(routine, "wboard_inbox");
  expect(inbox).toContain("human message");
  expect(inbox).toContain("Skip the docs.");
  const notes = [messageId(native.inbox[1]!), messageId(inbox)];
  await use(cloud, "wboard_ack", { id: notes[0] });
  await use(routine, "wboard_ack", { id: notes[1] });
  expect(notes.map((id) => messages.get(id)!.state)).toEqual(["acknowledged", "acknowledged"]);

  // Both finish, every message was answered for, and the org paid from start to end.
  adapter.finish("fake_1", `https://github.com/${ORG}/app/pull/9`);
  await sync();
  await use(routine, "wboard_release", { task: ROUTINE_TASK });
  expect(await board.list()).toEqual([]);
  expect(await internal.get(run!.id)).toMatchObject({ state: "completed", payer: "org", pilot: "ada" });
  expect(messages.get(asked)).toMatchObject({ state: "acknowledged" });
  expect(messages.get(replied)).toMatchObject({
    state: "acknowledged",
    replyTo: asked,
    thread: messages.get(asked)!.thread,
  });
});
