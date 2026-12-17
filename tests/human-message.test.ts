import { describe, expect, test } from "bun:test";
import type { Address, MessageRecord } from "@/core/message.ts";
import { createMessageTools } from "@/mcp/message-tools.ts";
import { createMessageClient } from "@/presence/messages.ts";
import { deliveryText } from "@/worker/cloud-delivery.ts";
import { type Actions, handleAction } from "@/web/actions.ts";
import { humanMessage } from "@/web/human-message.ts";
import { messageOrg } from "./fixtures/message-org.ts";

const H = "http://127.0.0.1:4800";

type Org = ReturnType<typeof messageOrg>;

/** Card is the card's message action for one person, wired to an org's message API as that person. */
interface Card {
  actions: Actions;
  org: Org;
}

/** clientOf is a message client for `token` naming `session` ("" for none), reaching `org`'s message API. */
function clientOf(org: Org, token: string, session = "") {
  const fetcher = (url: string, init: { method?: string; body?: string; headers: Record<string, string> }) =>
    org.call(
      token,
      init.method ?? "GET",
      new URL(url).pathname.slice("/v1/messages".length),
      init.body && JSON.parse(init.body),
      session || undefined,
    );
  return createMessageClient("https://p.test", token, session, fetcher as never);
}

/** card is `token`'s card message action on a fresh org. */
function card(token: string): Card {
  const org = messageOrg();
  const message = humanMessage(clientOf(org, token));
  return { org, actions: { token: "tok", runners: async () => [], start: async () => {}, message } };
}

const post = (actions: Actions, body: unknown, headers: Record<string, string> = {}) =>
  handleAction(
    new Request(`${H}/api/message`, {
      method: "POST",
      headers: { origin: H, "content-type": "application/json", "x-wboard-token": "tok", ...headers },
      body: JSON.stringify(body),
    }),
    actions,
  )!;

const human = (task: string, kind = "human") => ({
  to: { kind: "task", id: task } as Address,
  kind,
  body: "stop and wait",
  idempotencyKey: `k-${kind}`,
});

const inboxOf = async (org: Org, token: string, session: string) =>
  (await (await org.call(token, "POST", "/read", undefined, session)).json()) as MessageRecord[];

describe("a human message from the card", () => {
  test("reaches a local session holding the task, labeled human and from the person", async () => {
    const { actions, org } = card("t-cy");
    const response = await post(actions, { task: "acme/app#7", body: "  please stop  ", key: "k1" });
    expect(response?.status).toBe(202);
    const inbox = await inboxOf(org, "t-ada", "s1");
    expect(inbox).toHaveLength(1);
    expect(inbox[0]).toMatchObject({ kind: "human", body: "please stop", from: { kind: "person", id: "prof_cy" } });
    expect(deliveryText(inbox[0]!)).toContain("human message");
  });

  test("reaches a cloud session on the task", async () => {
    const { actions, org } = card("t-cy");
    expect((await post(actions, { task: "acme/app#8", body: "status?", key: "k1" }))?.status).toBe(202);
    const inbox = await inboxOf(org, "t-bob", "ws_2");
    expect(inbox).toMatchObject([{ kind: "human", body: "status?", from: { kind: "person", id: "prof_cy" } }]);
  });

  test("sends once when the page retries a draft with its key", async () => {
    const { actions, org } = card("t-cy");
    for (let i = 0; i < 2; i++) await post(actions, { task: "acme/app#7", body: "once", key: "k1" });
    expect(org.store.inbox([{ kind: "task", id: "acme/app#7" }])).toHaveLength(1);
  });

  test("passes the server's refusals on as 4xx: a non-member, and a task no one holds", async () => {
    const outsider = card("t-nobody");
    expect((await post(outsider.actions, { task: "acme/app#7", body: "hi", key: "k" }))?.status).toBe(403);
    expect(outsider.org.store.inbox([{ kind: "task", id: "acme/app#7" }])).toHaveLength(0);
    const unheld = await post(card("t-cy").actions, { task: "acme/app#999", body: "hi", key: "k" });
    expect(unheld?.status).toBe(409);
    expect(await unheld?.json()).toEqual({ error: "messages: HTTP 409 no session holds acme/app#999" });
  });

  test("is refused from another site, without a body or key, too long, or to a malformed task", async () => {
    const { actions } = card("t-cy");
    const ok = { task: "acme/app#7", body: "hi", key: "k" };
    expect((await post(actions, ok, { origin: "http://evil.example" }))?.status).toBe(403);
    expect((await post(actions, { ...ok, body: "   " }))?.status).toBe(400);
    expect((await post(actions, { body: "hi", key: "k" }))?.status).toBe(400);
    expect((await post(actions, { task: "acme/app#7", body: "hi" }))?.status).toBe(400);
    expect((await post(actions, { ...ok, body: "x".repeat(4001) }))?.status).toBe(400);
    expect((await post(actions, { ...ok, task: "not a task" }))?.status).toBe(400);
  });
});

describe("the human kind is reserved", () => {
  test("the message API refuses it from an unclaimed session, a lease session, and a session token", async () => {
    const org = messageOrg();
    const unclaimed = await org.call("t-cy", "POST", "", human("acme/app#8"), "mcp-1");
    expect(unclaimed.status).toBe(400);
    expect(await unclaimed.json()).toEqual({
      error: "the human kind is reserved for a person's message from a board card",
    });
    expect((await org.call("t-ada", "POST", "", human("acme/app#7", "Human "), "s1")).status).toBe(400);
    expect((await org.call("t-bob", "POST", "", human("acme/app#9"), "ws_2")).status).toBe(400);
    expect((await org.asToken("ws_2", "POST", "", human("acme/app#9", " HUMAN"))).status).toBe(400);
    expect(
      org.store.inbox([
        { kind: "task", id: "acme/app#7" },
        { kind: "task", id: "acme/app#9" },
      ]),
    ).toHaveLength(0);
  });

  test("the message API takes it only from a person naming no session, to a held task, stored as human", async () => {
    const org = messageOrg();
    expect(
      (await org.call("t-cy", "POST", "", { ...human("acme/app#7"), to: { kind: "person", id: "ada" } })).status,
    ).toBe(400);
    const sent = await org.call("t-cy", "POST", "", human("acme/app#7", " Human"));
    expect(sent.status).toBe(201);
    expect(await sent.json()).toMatchObject({ kind: "human", from: { kind: "person", id: "prof_cy" } });
  });

  test("wboard_send refuses it, and the server refuses it from an MCP session's client as well", async () => {
    const org = messageOrg();
    const client = clientOf(org, "t-cy", "mcp-1");
    const send = createMessageTools({ messages: () => client }).find((tool) => tool.name === "wboard_send")!;
    await expect(send.run({ to: "task:acme/app#8", body: "hi", kind: "human" })).rejects.toThrow(/reserved/);
    await expect(send.run({ to: "task:acme/app#8", body: "hi", kind: " Human" })).rejects.toThrow(/reserved/);
    await expect(client.send(human("acme/app#8"))).rejects.toThrow(/HTTP 400/);
    expect(await send.run({ to: "task:acme/app#8", body: "hi", kind: "humane" })).toContain("sent msg_1");
    expect(org.store.inbox([{ kind: "task", id: "acme/app#8" }])).toMatchObject([{ kind: "humane" }]);
  });
});
