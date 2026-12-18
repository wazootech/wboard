import { expect, test } from "bun:test";
import { bodyMatches } from "@/core/log/hash.ts";
import type { SessionRecord } from "@/core/session.ts";
import { KEEP_FINAL_MS, MessageStore } from "@/worker/messages.ts";
import { MessageEvents } from "@/worker/message-events.ts";
import { EventLog } from "@/worker/event-log.ts";
import { NOW } from "./fixtures/event-draft.ts";
import { memorySql } from "./fixtures/memory-sql.ts";

const PROFILE = "prof_00000000-0000-4000-8000-000000000042";
const OTHER = "prof_00000000-0000-4000-8000-000000000043";

const run = (id: string, state: string) =>
  ({
    id,
    task: "acme/app#8",
    state,
    userId: 43,
    pilot: "bob",
  }) as SessionRecord;
const runs: Record<string, SessionRecord> = {
  ws_2: run("ws_2", "running"),
  ws_9: run("ws_9", "completed"),
};

function setup() {
  const sql = memorySql();
  const log = new EventLog(
    sql,
    () => "acme",
    () => NOW,
  );
  let n = 0;
  const store = new MessageStore(
    sql,
    () => NOW,
    () => `msg_${++n}`,
    new MessageEvents(
      log,
      (id) => runs[id],
      (userId) => `prof_00000000-0000-4000-8000-${String(userId).padStart(12, "0")}`,
    ),
  );
  return { sql, log, store };
}

const draft = (over = {}) => ({
  from: { kind: "person" as const, id: PROFILE },
  to: { kind: "session" as const, id: "ws_2" },
  kind: "question",
  body: "Which branch?",
  idempotencyKey: "k1",
  ...over,
});

test("a send logs who, what kind, priority, and a salted body hash, never the body", () => {
  const { log, store } = setup();
  const { message } = store.send(draft({ priority: "urgent" }));
  const [event] = log.range(0, 10);
  expect(event?.kind).toBe("message_sent");
  expect(event?.actor).toEqual({
    kind: "human",
    profile_id: PROFILE,
    agent_profile_id: null,
  });
  expect(event?.subject.message_id).toBe("msg_1");
  expect(event?.detail).toEqual({
    from: PROFILE,
    to: "ws_2",
    message_kind: "question",
    priority: "urgent",
  });
  expect(JSON.stringify(event)).not.toContain("Which branch?");
  const salt = store.salt(message.id) ?? "";
  expect(salt).toMatch(/^[0-9a-f]{64}$/);
  expect(JSON.stringify(event)).not.toContain(salt);
  const [hash] = event?.content_hashes ?? [];
  expect(hash && bodyMatches(salt, "Which branch?", hash)).toBe(true);
  expect(hash && bodyMatches(salt, "Another body", hash)).toBe(false);
  expect(JSON.stringify(message)).not.toContain(salt);
});

test("a repeated send logs nothing, and each message has its own salt", () => {
  const { log, store } = setup();
  const first = store.send(draft()).message;
  store.send(draft());
  expect(log.stats().count).toBe(1);
  const second = store.send(draft({ idempotencyKey: "k2" })).message;
  expect(store.salt(first.id)).not.toBe(store.salt(second.id));
});

test("a task address has no ref; the task is the work item", () => {
  const { log, store } = setup();
  store.send(draft({ to: { kind: "task", id: "Acme/App#7" } }));
  const [event] = log.range(0, 10);
  expect(event?.detail).toEqual({
    from: PROFILE,
    message_kind: "question",
    priority: "normal",
  });
  expect(event?.subject.work_item).toBe("acme/app#7");
});

test("an older, login-keyed address is left out rather than failing the send", () => {
  const { log, store } = setup();
  store.send(draft({ from: { kind: "person", id: "ada" } }));
  const [event] = log.range(0, 10);
  expect(event?.actor.profile_id).toBeNull();
  expect(event?.detail).toEqual({
    to: "ws_2",
    message_kind: "question",
    priority: "normal",
  });
});

test("only a move to acknowledged logs, as the recipient, and only once", () => {
  const { log, store } = setup();
  store.send(draft({ to: { kind: "person", id: OTHER } }));
  store.move("msg_1", "pushed");
  store.move("msg_1", "seen");
  expect(log.stats().count).toBe(1);
  const by = {
    address: { kind: "person" as const, id: OTHER },
    profile: OTHER,
  };
  store.move("msg_1", "acknowledged", undefined, by);
  store.move("msg_1", "acknowledged", undefined, by);
  const [, ack] = log.range(0, 10);
  expect(log.stats().count).toBe(2);
  expect([ack?.kind, ack?.actor.profile_id, ack?.subject.message_id]).toEqual(["message_acknowledged", OTHER, "msg_1"]);
});

test("a failed append rolls the send back, and a swept message takes its salt", () => {
  const { sql, store } = setup();
  expect(() => store.send(draft({ body: "bad \ud800" }))).toThrow();
  expect(store.get("msg_1")).toBeUndefined();
  expect(sql.exec("SELECT COUNT(*) AS n FROM message_salts").toArray()[0]?.n).toBe(0);
  store.send(draft());
  store.move("msg_2", "failed");
  store.send(draft({ idempotencyKey: "k3" }));
  const late = new MessageStore(sql, () => NOW + KEEP_FINAL_MS + 1);
  late.sweep();
  expect(late.salt("msg_2")).toBeUndefined();
  expect(late.salt("msg_3")).toMatch(/^[0-9a-f]{64}$/);
});

const kinds = (log: ReturnType<typeof setup>["log"]) => log.range(0, 10).map((event) => event.kind);

test("a session is named only when it is registered: an unknown recipient or a lease named ws_ is left out", () => {
  const { log, store } = setup();
  store.send(draft({ to: { kind: "session", id: `ws_${"a".repeat(190)}` } }));
  store.send(
    draft({
      from: { kind: "session", id: "ws_local-lease" },
      idempotencyKey: "k2",
    }),
    {
      from: [PROFILE],
      to: [],
    },
  );
  const [first, second] = log.range(0, 10);
  expect(first?.detail).toEqual({
    from: PROFILE,
    message_kind: "question",
    priority: "normal",
  });
  expect(second?.subject.run_id).toBeNull();
  expect(second?.detail).toEqual({
    to: "ws_2",
    message_kind: "question",
    priority: "normal",
  });
  expect(kinds(log)).toEqual(["message_sent", "message_sent"]);
});

test("a registered session sends as agent_run under its owner, with its task as the work item", () => {
  const { log, store } = setup();
  const from = { kind: "session" as const, id: "ws_2" };
  store.send(draft({ from, to: { kind: "person", id: OTHER } }), {
    from: [OTHER],
    to: [],
  });
  const event = log.range(0, 10).find((entry) => entry.kind === "message_sent");
  expect(event?.actor).toEqual({
    kind: "agent_run",
    profile_id: OTHER,
    agent_profile_id: null,
  });
  expect([event?.subject.run_id, event?.subject.work_item]).toEqual(["ws_2", "acme/app#8"]);
  expect(event?.detail.from).toBe("ws_2");
});

test("an ended run, or a run another profile owns, is not an acting side", () => {
  const { log, store } = setup();
  const to = { kind: "person" as const, id: OTHER };
  store.send(draft({ from: { kind: "session", id: "ws_9" }, to }), {
    from: [OTHER],
    to: [],
  });
  store.send(draft({ from: { kind: "session", id: "ws_2" }, to, idempotencyKey: "k2" }), { from: [PROFILE], to: [] });
  const sent = log.range(0, 10).filter((entry) => entry.kind === "message_sent");
  expect(sent.map((entry) => entry.subject.run_id)).toEqual([null, null]);
  expect(sent.map((entry) => entry.subject.work_item)).toEqual([null, null]);
  expect(sent.some((entry) => "from" in entry.detail)).toBe(false);
  expect(sent.map((entry) => entry.actor.kind)).toEqual(["agent_run", "agent_run"]);
});

test("a legacy numeric owner gives a session actor no profile", () => {
  const { log, store } = setup();
  store.send(draft({ from: { kind: "session", id: "ws_2" } }), {
    from: [42],
    to: [],
  });
  expect(log.range(0, 10).find((entry) => entry.kind === "message_sent")?.actor.profile_id).toBeNull();
});

test("an acknowledgement is by whoever acknowledged, not by the stored recipient", () => {
  const { log, store } = setup();
  const to = { kind: "task" as const, id: "acme/app#8" };
  store.send(draft({ to }));
  store.send(draft({ to, idempotencyKey: "k2" }));
  store.move("msg_1", "acknowledged", undefined, {
    address: { kind: "session", id: "ws_2" },
    profile: OTHER,
  });
  store.move("msg_2", "acknowledged", undefined, {
    address: { kind: "person", id: OTHER },
    profile: OTHER,
  });
  const acks = log.range(0, 10).filter((event) => event.kind === "message_acknowledged");
  expect(acks.map((event) => event.actor)).toEqual([
    { kind: "agent_run", profile_id: OTHER, agent_profile_id: null },
    { kind: "human", profile_id: OTHER, agent_profile_id: null },
  ]);
  expect(acks.map((event) => event.subject.run_id)).toEqual(["ws_2", null]);
  store.send(draft({ to, idempotencyKey: "k3" }));
  store.move("msg_3", "acknowledged", undefined, {
    address: { kind: "session", id: "ws_2" },
    profile: OTHER,
  });
  expect(kinds(log)).toContain("run_segment_started");
});

test("a move with no caller acknowledges as system", () => {
  const { log, store } = setup();
  store.send(draft({ to: { kind: "task", id: "acme/app#8" } }));
  store.move("msg_1", "acknowledged");
  expect(log.range(1, 5)[0]?.actor).toEqual({
    kind: "system",
    profile_id: null,
    agent_profile_id: null,
  });
});
