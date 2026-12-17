import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { Glob } from "bun";
import { genesisHash, sensitiveDigest } from "@/core/log/hash.ts";
import type { EventDraft } from "@/core/log/types.ts";
import { verifyRange } from "@/core/log/verify.ts";
import { EventLog } from "@/worker/event-log.ts";
import { EVENTS_PATH, handleEvents } from "@/worker/events-route.ts";
import { memorySql } from "./fixtures/memory-sql.ts";

const ORG = "acme";
const NOW = 10 * 86_400_000;

const draft = (over: Partial<EventDraft> = {}, run: string | null = "ws_1"): EventDraft => ({
  kind: "run_started",
  actor: { kind: "system", profile_id: null, agent_profile_id: null },
  subject: {
    work_item: "acme/app#7",
    run_id: run,
    attempt_id: null,
    delegation_id: null,
    message_id: null,
    verdict_id: null,
    checkpoint_id: null,
    target_run_id: null,
    supersedes_seq: null,
  },
  terminal_code: null,
  failure_reason: null,
  activity: null,
  definition_hash: null,
  observed_at: NOW,
  detail: { state: "running" },
  content_hashes: [],
  sensitive: null,
  ...over,
});

const open = (sql = memorySql()) => ({ sql, log: new EventLog(sql, ORG, () => NOW) });

test("appends chain from the org's genesis hash and verify", () => {
  const { log } = open();
  const events = [log.append(draft()), log.append(draft({}, "ws_2")), log.append(draft())];
  expect(events.map((event) => event.seq)).toEqual([1, 2, 3]);
  expect(events.map((event) => event.id)).toEqual(["evt_1", "evt_2", "evt_3"]);
  expect(events[0]?.prev_hash).toBe(genesisHash(ORG));
  expect(events[1]?.prev_hash).toBe(events[0]?.event_hash);
  expect(events.map((event) => event.run_seq)).toEqual([1, 1, 2]);
  expect(verifyRange(log.range(0, 10), genesisHash(ORG))).toEqual({ ok: true, count: 3 });
  expect(log.range(1, 1).map((event) => event.seq)).toEqual([2]);
});

test("a removed or edited event in a range breaks the chain at its sequence", () => {
  const { log } = open();
  for (let i = 0; i < 4; i++) log.append(draft());
  const events = log.range(0, 10);
  expect(verifyRange([events[0]!, events[2]!, events[3]!], genesisHash(ORG))).toMatchObject({
    ok: false,
    brokenSeq: 2,
  });
  const edited = { ...events[1]!, detail: { state: "lost" } };
  expect(verifyRange([events[0]!, edited, events[2]!], genesisHash(ORG))).toMatchObject({ ok: false, brokenSeq: 2 });
});

test("concurrent appends give gapless, unique sequences", async () => {
  const { log } = open();
  const events = await Promise.all(Array.from({ length: 20 }, async () => log.append(draft())));
  expect(events.map((event) => event.seq)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
});

test("after reopening the database the sequence and chain continue", () => {
  const db = new Database(":memory:");
  const first = open(memorySql(db)).log.append(draft());
  const next = open(memorySql(db)).log.append(draft());
  expect(next.seq).toBe(2);
  expect(next.prev_hash).toBe(first.event_hash);
});

test("the database refuses an update or a delete of an event", () => {
  const { sql, log } = open();
  log.append(draft());
  expect(() => sql.exec("UPDATE events SET kind = 'run_lost'")).toThrow("append-only");
  expect(() => sql.exec("DELETE FROM events")).toThrow("append-only");
  expect(sql.exec("SELECT kind FROM events").toArray()).toEqual([{ kind: "run_started" }]);
});

test("no source file updates or deletes events", async () => {
  for await (const path of new Glob("src/**/*.ts").scan(".")) {
    const text = await Bun.file(path).text();
    expect(text).not.toMatch(/UPDATE events|DELETE FROM events/i);
  }
});

test("an append that throws rolls back the state write it was made with", () => {
  const { sql, log } = open();
  sql.exec("CREATE TABLE state (v TEXT)");
  const write = () =>
    sql.transactionSync(() => {
      sql.exec("INSERT INTO state VALUES ('x')");
      log.append(draft({ detail: { body: "hi" } }));
    });
  expect(write).toThrow();
  expect(sql.exec("SELECT v FROM state").toArray()).toEqual([]);
  expect(log.append(draft()).seq).toBe(1);
});

test("sensitive fields are stored apart and join back on a read", () => {
  const { sql, log } = open();
  const event = log.append(draft({ sensitive: { why: "needs a person" } }));
  expect(JSON.stringify(sql.exec("SELECT envelope FROM events").toArray())).not.toContain("needs a person");
  const salt = String(sql.exec("SELECT salt FROM event_sensitive").toArray()[0]?.salt);
  expect(sensitiveDigest(salt, { why: "needs a person" })).toBe(event.sensitive_digest as string);
  expect(log.range(0, 1)[0]?.sensitive).toEqual({ why: "needs a person" });
  expect(log.range(0, 1)[0]?.event_hash).toBe(event.event_hash);
});

test("a draft with a body, prompt, long string, or key off its kind's list is refused and writes nothing", () => {
  const { log } = open();
  const refused = [
    { detail: { body: "hello" } },
    { detail: { prompt: "do it" } },
    { detail: { reason: "free text" } },
    { detail: { state: "x".repeat(201) } },
    { detail: { state: 1.5 } },
    { detail: { state: "running", login: "ada" } },
    { kind: "run_activity_changed", detail: { cents: 5 } },
    { kind: "export_recorded", detail: { state: "running" } },
    { actor: { kind: "human", profile_id: "ada", agent_profile_id: null } },
    { sensitive: { why: "x".repeat(201) } },
    { sensitive: { body: "hello" } as object },
    { token: "ghp_x" } as object,
    { kind: "heartbeat" } as object,
  ];
  for (const over of refused) expect(() => log.append(draft(over as Partial<EventDraft>))).toThrow();
  expect(log.range(0, 10)).toEqual([]);
  expect(() => log.append(draft({ detail: { state: "x".repeat(200) } }))).not.toThrow();
});

test("the stats route counts events, the last day's events, and the database size", async () => {
  const { sql } = open();
  let now = NOW - 2 * 86_400_000;
  const log = new EventLog(sql, ORG, () => now);
  log.append(draft());
  now = NOW;
  log.append(draft());
  const get = (method: string, path: string) => handleEvents(new Request(`https://x${path}`, { method }), log);
  expect(await get("GET", `${EVENTS_PATH}stats`).json()).toEqual({ count: 2, last24h: 1, databaseSize: 4096 });
  expect(get("POST", `${EVENTS_PATH}stats`).status).toBe(405);
  expect(get("GET", `${EVENTS_PATH}other`).status).toBe(404);
});
