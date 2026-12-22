import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { DurableObjectState } from "@cloudflare/workers-types";
import { signatureOf, signingKey, termsHash } from "@/core/delegation/sign.ts";
import { eventHash } from "@/core/log/hash.ts";
import type { LogEvent } from "@/core/log/types.ts";
import { contentHashOf } from "@/core/seal/hash.ts";
import { revocationKey, signRevocation } from "@/core/seal/revocation.ts";
import { signWaiver, waiverKey } from "@/core/seal/waiver.ts";
import { verdictContentHash } from "@/core/verdict/hash.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import { createDelegationTables, saveDelegation } from "@/worker/delegation-rows.ts";
import { PresenceObject } from "@/worker/durable-object.ts";
import { EventLog } from "@/worker/event-log.ts";
import { redact } from "@/worker/redact.ts";
import { createRevocationTable, saveRevocation } from "@/worker/revocation-rows.ts";
import { ORG_HEADER } from "@/worker/route.ts";
import { createSealTables, saveSeal } from "@/worker/seal-rows.ts";
import { createVerdictTables, saveVerdict } from "@/worker/verdict-rows.ts";
import { MAX_FAILED_IDS, type Tally } from "@/worker/verify-route.ts";
import { createWaiverTables, saveWaiver } from "@/worker/waiver-rows.ts";
import { signedDelegation } from "./fixtures/delegation-fixture.ts";
import { draft } from "./fixtures/event-draft.ts";
import {
  goldenEvent,
  goldenSeal,
  goldenTerms,
  goldenVerdict,
  goldenWaiver,
  registerGolden,
} from "./fixtures/golden-records.ts";
import { memorySql, SEEDED } from "./fixtures/memory-sql.ts";

const SECRET = "ef".repeat(32);
const WAIVER = "waiver_00000000-0000-4000-8000-000000000001";

beforeEach(() => {
  spyOn(globalThis, "fetch").mockImplementation((async (_url: unknown, init?: RequestInit) => {
    const token = new Headers(init?.headers).get("authorization") ?? "";
    if (token.includes("stranger")) return new Response("no", { status: 404 });
    return Response.json({ role: token.includes("owner") ? "admin" : "member", state: "active" });
  }) as typeof fetch);
});
afterEach(() => mock.restore());

/** stored is an org's database holding every hashed record type, with and without a repository reference. */
function stored() {
  const sql = memorySql();
  sql.exec("DELETE FROM delegations WHERE id = ?", SEEDED);
  registerGolden(sql);
  const log = new EventLog(sql, () => "acme");
  log.append(draft({ subject: goldenEvent(true).subject }));
  log.append(draft({ sensitive: { why: "kept" } }));
  log.append(draft({ sensitive: { why: "gone" } }));
  redact(log, 3, "prof_00000000-0000-4000-8000-000000000042", "secret", 1);
  createVerdictTables(sql);
  createSealTables(sql, 1);
  createWaiverTables(sql);
  createRevocationTable(sql);
  createDelegationTables(sql);
  const events = Number(sql.exec("SELECT COUNT(*) AS n FROM events").toArray()[0]?.n);
  for (const refs of [true, false]) {
    const n = refs ? 1 : 2;
    const verdict: VerdictRecord = { ...goldenVerdict(refs), org: "acme", workItem: `acme/app#${n}` };
    const hash = verdictContentHash(verdict);
    saveVerdict(sql, { ...verdict, id: `vrd_${hash}` }, hash);
    const seal = { ...goldenSeal(refs), id: `seal_${n}`, runId: `ws_${n}` };
    saveSeal(sql, { ...seal, contentHash: contentHashOf(seal) });
    const signed = signedDelegation(SECRET, "acme", `dlg_${n}`, "acme/app#7");
    const granted = { ...signed.granted, workItemRef: goldenTerms(refs).workItemRef };
    const terms = { ...signed, granted, effective: granted, termsHash: termsHash(granted), intentKey: `k${n}` };
    saveDelegation(sql, { ...terms, signature: signatureOf(signingKey(SECRET), terms) }, true);
  }
  saveWaiver(sql, signWaiver(waiverKey(SECRET), goldenWaiver(true)));
  const withdrawal = { id: "r1", org: "acme", runId: "ws_1", waiverId: WAIVER, signedAt: 7 };
  const by = "prof_00000000-0000-4000-8000-000000000042";
  saveRevocation(sql, signRevocation(revocationKey(SECRET), { ...withdrawal, withdrawnBy: by }));
  return { sql, events };
}

function ask(sql: ReturnType<typeof memorySql>, query = "", token = "owner", method = "GET") {
  const kv = { get: () => undefined, put: () => expect.unreachable("wrote"), list: () => [], delete: () => false };
  const storage = { sql, transactionSync: sql.transactionSync, kv, setAlarm() {}, deleteAlarm() {} };
  const state = { storage, getWebSockets: () => [], acceptWebSocket() {} } as unknown as DurableObjectState;
  const headers: Record<string, string> = { [ORG_HEADER]: "acme" };
  if (token) headers.authorization = `Bearer ${token}`;
  const url = `https://presence.internal/v1/events/verify${query}`;
  return new PresenceObject(state, { SESSION_SECRET: SECRET }).fetch(new Request(url, { method, headers }));
}

interface Answer {
  types: Record<string, Tally>;
  next: string | null;
}
const check = async (sql: ReturnType<typeof memorySql>, query = "") => (await (await ask(sql, query)).json()) as Answer;
const failed = (answer: Answer) =>
  Object.entries(answer.types).flatMap(([type, tally]) => tally.failedIds.map((id) => `${type} ${id}`));

/** change rewrites one column behind the append-only triggers, as a damaged store would. */
function change(sql: ReturnType<typeof memorySql>, table: string, set: string, where = "1 = 1") {
  for (const row of sql.exec("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ?", table).toArray())
    sql.exec(`DROP TRIGGER ${String(row.name)}`);
  sql.exec(`UPDATE ${table} SET ${set} WHERE ${where}`);
}

describe("verifying the stored records", () => {
  test("counts every type, with and without references, and writes nothing", async () => {
    const { sql, events } = stored();
    const all = () => {
      const tables = sql.exec("SELECT name, sql FROM sqlite_master ORDER BY name").toArray();
      const names = tables.filter((t) => String(t.sql).startsWith("CREATE TABLE")).map((t) => String(t.name));
      return JSON.stringify([tables, names.map((name) => sql.exec(`SELECT * FROM ${name}`).toArray())]);
    };
    const before = all();
    const answer = await check(sql);
    const none = { failed: 0, failedIds: [] };
    expect(answer).toEqual({
      types: {
        events: { verified: events, ...none, withRefs: 1, withoutRefs: events - 1 },
        verdicts: { verified: 2, ...none, withRefs: 1, withoutRefs: 1 },
        seals: { verified: 2, ...none, withRefs: 1, withoutRefs: 1 },
        delegations: { verified: 2, ...none, withRefs: 1, withoutRefs: 1 },
        waivers: { verified: 1, ...none, withRefs: 1, withoutRefs: 0 },
        withdrawals: { verified: 1, ...none },
      },
      next: null,
    });
    expect(all()).toBe(before);
  });

  test("pages with a cursor until every record is checked once", async () => {
    const { sql, events } = stored();
    let cursor: string | null = null;
    let total = 0;
    let requests = 0;
    do {
      const answer: Answer = await check(sql, `?limit=2${cursor ? `&cursor=${cursor}` : ""}`);
      const tallies = Object.values(answer.types);
      const read = tallies.reduce((sum, t) => sum + t.verified + t.failed, 0);
      expect(read).toBeLessThanOrEqual(2);
      [total, cursor, requests] = [total + read, answer.next, requests + 1];
    } while (cursor && requests < 50);
    expect(total).toBe(events + 8);
  });

  test("an empty store answers zeros and makes no table", async () => {
    const sql = memorySql();
    sql.exec("DROP TABLE delegations");
    expect((await check(sql)).next).toBeNull();
    expect(sql.exec("SELECT name FROM sqlite_master WHERE type = 'table'").toArray()).toEqual([]);
  });

  test.each([
    ["events", "envelope = replace(envelope, 'running', 'stopped')", "seq = 1", "events evt_1"],
    [
      "events",
      "envelope = replace(envelope, '\"schema_version\":1', '\"schema_version\":2')",
      "seq = 1",
      "events evt_1",
    ],
    ["events", "envelope = json_set(envelope, '$.added', 1)", "seq = 1", "events evt_1"],
    ["event_sensitive", "fields = replace(fields, 'kept', 'other')", "seq = 2", "events evt_2"],
    ["verdicts", "detail = replace(detail, '\"pass\"', '\"fail\"')", "rowid = 1", "verdicts"],
    ["verdicts", "detail = json_set(detail, '$.added', 1)", "rowid = 1", "verdicts"],
    ["verdicts", "detail = json_set(detail, '$.verifier.added', 1)", "rowid = 1", "verdicts"],
    ["seals", "detail = replace(detail, '\"reported\"', '\"stopped\"')", "rowid = 1", "seals seal_1"],
    ["seals", "detail = json_set(detail, '$.scopes[0].added', 1)", "rowid = 1", "seals seal_1"],
    ["delegations", "detail = replace(detail, '500', '900')", "id = 'dlg_1'", "delegations dlg_1"],
    ["seal_waivers", "detail = replace(detail, '\"other\"', '\"capture_unavailable\"')", "1 = 1", `waivers ${WAIVER}`],
    ["seal_waiver_revocations", "detail = json_set(detail, '$.signedAt', 8)", "1 = 1", `withdrawals ${WAIVER}`],
    ["verdicts", "detail = 'not json'", "rowid = 1", "verdicts"],
  ])("a changed row in %s fails: %s", async (table, set, where, expected) => {
    const { sql } = stored();
    change(sql, table, set, where);
    const found = failed(await check(sql));
    expect(found).toHaveLength(1);
    expect(found[0]).toStartWith(expected);
  });

  test.each([
    ["events", "event_hash = 'x'", "seq = (SELECT MAX(seq) FROM events)"],
    ["events", "prev_hash = 'x'", "seq = 1"],
    ["verdicts", "content_hash = 'x'", "rowid = 1"],
    ["seals", "content_hash = 'x'", "rowid = 1"],
  ])("a changed hash column of %s fails: %s", async (table, set, where) => {
    const { sql } = stored();
    change(sql, table, set, where);
    expect(failed(await check(sql))).toHaveLength(1);
  });

  test("an event of an unknown version fails, though its hash matches it", async () => {
    const { sql, events } = stored();
    const row = sql.exec("SELECT envelope FROM events WHERE seq = ?", events).toArray()[0];
    const event = { ...(JSON.parse(String(row?.envelope)) as LogEvent), schema_version: 2 };
    event.event_hash = eventHash(event);
    const set = `envelope = '${JSON.stringify(event)}', event_hash = '${event.event_hash}'`;
    change(sql, "events", set, `seq = ${events}`);
    expect(failed(await check(sql))).toEqual([`events evt_${events}`]);
  });

  test("a removed event, or sensitive fields gone with no tombstone, fails", async () => {
    const gap = stored();
    change(gap.sql, "events", "seq = seq");
    gap.sql.exec("DELETE FROM events WHERE seq = 2");
    expect(failed(await check(gap.sql))).toEqual(["events evt_3"]);
    const gone = stored();
    gone.sql.exec("DELETE FROM event_sensitive WHERE seq = 2");
    expect(failed(await check(gone.sql))).toEqual(["events evt_2"]);
  });

  test("names at most 100 failed IDs of a type, and counts them all", async () => {
    const { sql } = stored();
    const log = new EventLog(sql, () => "acme");
    for (let i = 0; i < MAX_FAILED_IDS + 5; i++) log.append(draft());
    change(sql, "events", "envelope = '{}'");
    const tally = (await check(sql)).types.events!;
    const all = Number(sql.exec("SELECT COUNT(*) AS n FROM events").toArray()[0]?.n);
    expect([tally.failed, tally.failedIds.length]).toEqual([all, MAX_FAILED_IDS]);
  });

  test("only an org owner may ask, and a member and a stranger are refused alike", async () => {
    const { sql } = stored();
    const answers = await Promise.all(["member", "stranger"].map((token) => ask(sql, "", token)));
    expect(answers.map((a) => a.status)).toEqual([403, 403]);
    expect(await answers[0]!.text()).toBe(await answers[1]!.text());
    expect((await ask(sql, "", "")).status).toBe(401);
    expect((await ask(sql, "", "owner", "POST")).status).toBe(405);
    for (const query of ["?limit=0", "?limit=1001", "?cursor=runs:0", "?cursor=events:x"])
      expect((await ask(sql, query)).status).toBe(400);
  });
});
