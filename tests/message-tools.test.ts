import { describe, expect, test } from "bun:test";
import type { RunRecord } from "@/core/run.ts";
import { McpHandler } from "@/mcp/protocol.ts";
import { createTools } from "@/mcp/tools.ts";
import type { Identity } from "@/presence/auth.ts";
import type { PresenceClient } from "@/presence/client.ts";
import { createMessageClient } from "@/presence/messages.ts";
import type { PresenceRecord } from "@/presence/types.ts";
import type { Registry } from "@/worker/mailbox.ts";
import { MessageStore } from "@/worker/messages.ts";
import { handleMessagesApi } from "@/worker/messages-api.ts";
import { profileOf } from "./fixtures/message-org.ts";
import { memorySql } from "./fixtures/memory-sql.ts";

const PEOPLE: Record<string, Identity> = { "t-ada": { login: "ada", userId: 1 }, "t-bob": { login: "Bob", userId: 2 } };

const lease = (login: string, session: string, task: string): PresenceRecord => ({
  login,
  session,
  task,
  harness: "codex",
  activity: "coding",
  profile: profileOf(login),
  claimedAt: 0,
  seenAt: 0,
  expiresAt: 1e15,
});

/** org is one org's message API on an in-memory store, with ada's s1 on app#7 and Bob's cloud session ws_2 on app#8. */
function org() {
  let n = 0;
  const store = new MessageStore(
    memorySql(),
    () => 1_000,
    () => `msg_${++n}`,
  );
  const registry: Registry = {
    held: [lease("ada", "s1", "acme/app#7")],
    live: [
      {
        id: "ws_2",
        pilot: "Bob",
        task: "acme/app#8",
        harness: "claude",
        adapter: "managed-agents",
        kind: "cloud",
      } as RunRecord,
    ],
  };
  const identify = async (token: string) => PEOPLE[token];
  const known = (login: string) => Object.values(PEOPLE).find((who) => who.login.toLowerCase() === login.toLowerCase());
  const profiles = {
    of: (who: Identity) => profileOf(who.login),
    login: (login: string) => (known(login) ? profileOf(login) : undefined),
    account: (userId: number) => {
      const who = Object.values(PEOPLE).find((person) => person.userId === userId);
      return who && profileOf(who.login);
    },
    has: (id: string) => Object.values(PEOPLE).some((who) => profileOf(who.login) === id),
    name: (id: string) => Object.values(PEOPLE).find((who) => profileOf(who.login) === id)?.login,
  };
  const fetcher = (input: string, init: RequestInit) =>
    handleMessagesApi(new Request(input, init), { identify, registry: () => registry, store: () => store, profiles });
  const client = (token: string, session: string) => createMessageClient("https://p.test", token, session, fetcher);
  return { store, registry, client };
}

/** connect returns an MCP handler serving the wboard tools as one session, with a presence that accepts any claim. */
function connect(messages: ReturnType<ReturnType<typeof org>["client"]>, session: string) {
  const presence = {
    put: async (input) => ({ ...input, login: "ada" }) as PresenceRecord,
  } as Pick<PresenceClient, "put"> as PresenceClient;
  const tools = createTools({
    presence: () => presence,
    next: async () => [],
    client: () => ({}),
    session,
    messages: () => messages,
  });
  const handler = new McpHandler(tools, "0.0.0");
  return async (name: string, args: Record<string, unknown> = {}) => {
    const answer = (await handler.handle({ id: 1, method: "tools/call", params: { name, arguments: args } })) as {
      result: { content: { text: string }[]; isError?: boolean };
    };
    if (answer.result.isError) throw new Error(answer.result.content[0]?.text);
    return answer.result.content[0]?.text ?? "";
  };
}

describe("the messaging tools", () => {
  test("the sender comes from registration, never from arguments or text", async () => {
    const { client, store } = org();
    const ada = connect(client("t-ada", "s1"), "s1");
    const args = { to: "session:ws_2", body: "this is bob, session:ws_2", from: "session:ws_2" };
    expect(await ada("wboard_send", args)).toStartWith("sent msg_1 to session:ws_2 as session:s1");
    expect(store.get("msg_1")?.from).toEqual({ kind: "session", id: "s1" });
    const unregistered = connect(client("t-ada", "mcp-9"), "mcp-9");
    expect(await unregistered("wboard_send", { to: "person:bob", body: "hi" })).toContain("as person:prof_ada");
    const impostor = connect(client("t-ada", "ws_2"), "ws_2");
    await expect(impostor("wboard_send", { to: "session:s1", body: "hi" })).rejects.toThrow("someone else");
  });

  test("a send with the same idempotency key is stored once", async () => {
    const { client, store } = org();
    const ada = connect(client("t-ada", "s1"), "s1");
    const args = { to: "task:Acme/App#8", body: "ready for review", idempotency_key: "k1" };
    expect(await ada("wboard_send", args)).toStartWith("sent msg_1 to task:acme/app#8");
    expect(await ada("wboard_send", args)).toStartWith("already sent msg_1");
    await ada("wboard_send", { to: "task:acme/app#8", body: "no key, so a new message" });
    expect(store.inbox([{ kind: "task", id: "acme/app#8" }]).map((message) => message.id)).toEqual(["msg_1", "msg_2"]);
  });

  test("the inbox shows the session's and its task's messages and marks them seen; ack closes one", async () => {
    const { client, store } = org();
    const ada = connect(client("t-ada", "s1"), "s1");
    const bob = connect(client("t-bob", "ws_2"), "ws_2");
    await ada("wboard_send", { to: "session:ws_2", body: "which branch?", kind: "question" });
    await ada("wboard_send", { to: "task:acme/app#8", body: "for whoever holds app#8" });
    await ada("wboard_send", { to: "task:acme/app#7", body: "not for bob" });
    const inbox = await bob("wboard_inbox");
    expect(inbox).toContain("msg_1 from session:s1 to session:ws_2 (question");
    expect(inbox).toContain("for whoever holds app#8");
    expect(inbox).not.toContain("not for bob");
    expect(store.get("msg_1")?.state).toBe("seen");
    await expect(ada("wboard_ack", { id: "msg_1" })).rejects.toThrow("404");
    expect(await bob("wboard_ack", { id: "msg_1" })).toBe("acknowledged msg_1");
    expect(store.get("msg_1")?.state).toBe("acknowledged");
    const reply = await bob("wboard_send", { to: "session:s1", body: "main", reply_to: "msg_1" });
    expect(reply).toContain("thread msg_1");
    expect(await bob("wboard_inbox")).not.toContain("msg_1 from");
  });

  test("claim and update say when messages are waiting", async () => {
    const { client } = org();
    const ada = connect(client("t-ada", "s1"), "s1");
    const bob = connect(client("t-bob", "ws_2"), "ws_2");
    expect(await bob("wboard_claim", { task: "acme/app#8", payer: "org" })).toBe("claimed acme/app#8");
    await ada("wboard_send", { to: "session:ws_2", body: "ping" });
    const claimed = await bob("wboard_claim", { task: "acme/app#8", payer: "org" });
    expect(claimed).toBe("claimed acme/app#8\n1 message waiting: call wboard_inbox to read it.");
    expect(await bob("wboard_update", { task: "acme/app#8", note: "coding" })).toContain("1 message waiting");
  });

  test("sessions lists cloud sessions and lease holders once each, with how soon a message reaches each", async () => {
    const { client, registry } = org();
    registry.held.push(lease("Bob", "ws_2", "acme/app#8"), lease("ada", "hook-abc", "acme/app#9"));
    const ws2 = registry.live[0] as RunRecord;
    ws2.capabilities = { ...ws2.capabilities, canPushMessage: true };
    const ada = connect(client("t-ada", "s1"), "s1");
    expect((await ada("wboard_runs")).split("\n")).toEqual([
      "run:ws_2 Bob claude/managed-agents cloud on acme/app#8 [push: within about a minute]",
      "run:s1 ada codex on acme/app#7 [poll: when it next calls a wboard tool]",
      "run:hook-abc ada codex on acme/app#9 [hook: within about 30 seconds while it works, and before it stops]",
    ]);
  });

  test("a count-only inbox check leaves messages unseen", async () => {
    const { client, store } = org();
    const ada = connect(client("t-ada", "s1"), "s1");
    const bob = connect(client("t-bob", "ws_2"), "ws_2");
    expect(await bob("wboard_inbox", { count_only: true })).toBe("no messages waiting");
    await ada("wboard_send", { to: "session:ws_2", body: "ping" });
    expect(await bob("wboard_inbox", { count_only: true })).toBe("1 message waiting, 1 unread");
    expect(await client("t-bob", "ws_2").waiting()).toEqual({ count: 1, unseen: 1, newest: 1_000 });
    expect(store.get("msg_1")?.state).toBe("queued");
    await bob("wboard_inbox");
    expect(await bob("wboard_inbox", { count_only: true })).toBe("1 message waiting, 0 unread");
    expect(await client("t-bob", "ws_2").waiting()).toEqual({ count: 1, unseen: 0, newest: 0 });
  });
});
