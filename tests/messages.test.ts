import { describe, expect, test } from "bun:test";
import { canMove, type MessageDraft, type MessageRecord, parseAddress } from "@/core/message.ts";
import { KEEP_FINAL_MS, MESSAGE_TTL_MS, MessageStore } from "@/worker/messages.ts";
import { handleMessages, MESSAGES_PATH } from "@/worker/messages-route.ts";
import { SessionStore } from "@/worker/sessions.ts";
import { memorySql } from "./fixtures/memory-sql.ts";

const draft = (over: Partial<MessageDraft> = {}): MessageDraft => ({
  from: { kind: "session", id: "ws_1" },
  to: { kind: "session", id: "ws_2" },
  kind: "question",
  body: "Which branch?",
  idempotencyKey: "send-1",
  ...over,
});

const ids = () => {
  let n = 0;
  return () => `msg_${++n}`;
};

describe("the delivery state machine", () => {
  test("messages move forward and never leave a final state", () => {
    expect(canMove("queued", "pushed")).toBe(true);
    expect(canMove("pushed", "queued")).toBe(true);
    expect(canMove("seen", "acknowledged")).toBe(true);
    expect(canMove("seen", "queued")).toBe(false);
    expect(canMove("seen", "expired")).toBe(false);
    for (const final of ["acknowledged", "failed", "expired"] as const) expect(canMove(final, "queued")).toBe(false);
  });

  test("addresses read as <kind>:<id>", () => {
    expect(parseAddress("task:acme/app#7")).toEqual({ kind: "task", id: "acme/app#7" });
    expect(parseAddress("robot:r2")).toBeUndefined();
    expect(parseAddress("session:")).toBeUndefined();
    expect(parseAddress("ws_1")).toBeUndefined();
  });
});

describe("the message store", () => {
  test("a retried send returns the first message instead of a second", () => {
    const store = new MessageStore(memorySql(), () => 1_000, ids());
    const first = store.send(draft());
    const again = store.send(draft({ body: "a retry" }));
    expect(first).toMatchObject({ created: true, message: { id: "msg_1", state: "queued", thread: "msg_1" } });
    expect(again).toEqual({ created: false, message: first.message });
    expect(store.send(draft({ from: { kind: "person", id: "ada" } })).created).toBe(true);
    expect(store.inbox([{ kind: "session", id: "ws_2" }])).toHaveLength(2);
  });

  test("a reply joins its parent's thread", () => {
    const store = new MessageStore(memorySql(), () => 1_000, ids());
    store.send(draft());
    const reply = store.send(draft({ from: { kind: "session", id: "ws_2" }, idempotencyKey: "r", replyTo: "msg_1" }));
    expect(reply.message).toMatchObject({ thread: "msg_1", replyTo: "msg_1", priority: "normal" });
  });

  test("moves record when each state was reached and count pushes", () => {
    let now = 1_000;
    const store = new MessageStore(memorySql(), () => now, ids());
    store.send(draft());
    now = 2_000;
    store.move("msg_1", "pushed");
    store.move("msg_1", "queued", "the backend was busy");
    now = 3_000;
    expect(store.move("msg_1", "pushed")?.kind).toBe("moved");
    expect(store.move("msg_1", "pushed")?.kind).toBe("same");
    const acked = store.move("msg_1", "acknowledged")?.message;
    expect(acked).toMatchObject({ attempts: 2, at: { queued: 1_000, pushed: 2_000, acknowledged: 3_000 } });
    expect(store.move("msg_1", "seen")).toMatchObject({ kind: "illegal", message: { state: "acknowledged" } });
    expect(store.move("nope", "seen")).toBeUndefined();
  });

  test("the inbox lists open messages, urgent first", () => {
    const store = new MessageStore(memorySql(), () => 1_000, ids());
    store.send(draft());
    store.send(draft({ idempotencyKey: "2", to: { kind: "task", id: "acme/app#7" }, priority: "urgent" }));
    store.send(draft({ idempotencyKey: "3" }));
    store.move("msg_3", "acknowledged");
    const to = [
      { kind: "session" as const, id: "ws_2" },
      { kind: "task" as const, id: "acme/app#7" },
    ];
    expect(store.inbox(to).map((message) => message.id)).toEqual(["msg_2", "msg_1"]);
    expect(store.inbox(to, true)).toHaveLength(3);
  });

  test("undelivered messages expire, and old final ones are dropped", () => {
    let now = 1_000;
    const store = new MessageStore(memorySql(), () => now, ids());
    store.send(draft({ expiresAt: 5_000 }));
    store.send(draft({ idempotencyKey: "2" }));
    store.move("msg_2", "seen");
    now = 5_000;
    expect(store.sweep()).toBe(1);
    expect(store.get("msg_1")).toMatchObject({ state: "expired", at: { expired: 5_000 } });
    expect(store.get("msg_2")?.state).toBe("seen");
    now = 5_000 + MESSAGE_TTL_MS + KEEP_FINAL_MS;
    store.sweep();
    expect(store.get("msg_1")).toBeUndefined();
    expect(store.get("msg_2")?.state).toBe("seen");
  });

  test("messages outlive the object that stored them and the session's release", () => {
    const sql = memorySql();
    new MessageStore(sql, () => 1_000, ids()).send(draft());
    new SessionStore(sql).endForTask("acme/app#7", "release");
    const revived = new MessageStore(sql, () => 2_000, ids());
    expect(revived.get("msg_1")?.state).toBe("queued");
    expect(revived.send(draft()).created).toBe(false);
  });
});

describe("the internal messages route", () => {
  const route = (store: MessageStore) => (path: string, init?: RequestInit) =>
    handleMessages(new Request(`https://presence.internal${MESSAGES_PATH}${path}`, init), store);
  const send = (body: unknown) => ({ method: "POST", body: JSON.stringify(body) });
  const patch = (body: unknown) => ({ method: "PATCH", body: JSON.stringify(body) });

  test("enqueues once per idempotency key, lists an inbox, and moves state", async () => {
    const at = route(new MessageStore(memorySql(), () => 1_000, ids()));
    expect((await at("", send(draft()))).status).toBe(201);
    expect((await at("", send(draft()))).status).toBe(200);
    expect((await at("", send({ ...draft(), idempotencyKey: "" }))).status).toBe(400);
    expect((await at("", send({ ...draft(), to: { kind: "robot", id: "r2" } }))).status).toBe(400);
    const inbox = (await (await at("?to=session:ws_2")).json()) as MessageRecord[];
    expect(inbox.map((message) => message.id)).toEqual(["msg_1"]);
    expect((await at("?to=robot:r2")).status).toBe(400);
    expect((await at("msg_1", patch({ state: "seen" }))).status).toBe(200);
    const refused = await at("msg_1", patch({ state: "queued" }));
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { message: MessageRecord }).message.state).toBe("seen");
    expect((await at("msg_1", patch({ state: "gone" }))).status).toBe(400);
    expect((await at("nope", patch({ state: "seen" }))).status).toBe(404);
    expect(((await (await at("msg_1")).json()) as MessageRecord).state).toBe("seen");
    expect((await at("msg_1", { method: "DELETE" })).status).toBe(405);
  });

  test("every request sweeps expired messages first", async () => {
    let now = 1_000;
    const at = route(new MessageStore(memorySql(), () => now, ids()));
    await at("", send(draft({ expiresAt: 2_000 })));
    now = 2_000;
    expect(await (await at("?to=session:ws_2")).json()).toEqual([]);
    expect((await at("msg_1", patch({ state: "pushed" }))).status).toBe(409);
  });
});
