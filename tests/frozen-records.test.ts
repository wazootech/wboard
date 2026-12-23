/*
 * The records this version of wboard wrote with repository references (#250, S9), one of every type with and without,
 * signed with a test key and naming only made-up things. A later version must still read them all.
 *
 * NEVER regenerate fixtures/frozen-records.json to make this test pass. Records like these are stored in production
 * and cannot be rewritten: a failure here means the new code can no longer read them, so fix the code.
 */
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { DurableObjectState } from "@cloudflare/workers-types";
import { genesisHash } from "@/core/log/hash.ts";
import { verifyRange } from "@/core/log/verify.ts";
import { PresenceObject } from "@/worker/durable-object.ts";
import { EventLog } from "@/worker/event-log.ts";
import { ORG_HEADER } from "@/worker/route.ts";
import type { Tally } from "@/worker/verify-route.ts";
import frozen from "./fixtures/frozen-records.json";
import { memorySql } from "./fixtures/memory-sql.ts";

/** SECRET is the test key the frozen records are signed with. */
const SECRET = "ef".repeat(32);

beforeEach(() => {
  spyOn(console, "warn").mockImplementation(() => {});
  spyOn(globalThis, "fetch").mockImplementation((async () =>
    Response.json({ role: "admin", state: "active" })) as unknown as typeof fetch);
});
afterEach(() => mock.restore());

/** open is the frozen database as this code opens it: its own tables and rows, then whatever the code adds. */
function open() {
  const db = new Database(":memory:");
  const tables = frozen.schema.filter((statement) => statement.startsWith("CREATE TABLE"));
  for (const statement of tables) db.run(statement);
  const sql = memorySql(db);
  for (const [table, row] of frozen.rows as [string, Record<string, string | number | null>][]) {
    const names = Object.keys(row);
    const holes = names.map(() => "?").join(", ");
    sql.exec(`INSERT INTO ${table} (${names.join(", ")}) VALUES (${holes})`, ...Object.values(row));
  }
  for (const statement of frozen.schema) if (!tables.includes(statement)) db.run(statement);
  const values = new Map<string, unknown>();
  const kv = {
    get: (k: string) => values.get(k),
    put: (k: string, v: unknown) => void values.set(k, v),
    list: () => [],
  };
  const storage = { sql, transactionSync: sql.transactionSync, kv, setAlarm() {}, deleteAlarm() {} };
  const state = { storage, getWebSockets: () => [] } as unknown as DurableObjectState;
  const object = new PresenceObject(state, { SESSION_SECRET: SECRET });
  const get = async <T>(path: string) => {
    const headers = { [ORG_HEADER]: frozen.org, authorization: "Bearer owner" };
    const response = await object.fetch(new Request(`https://presence.internal${path}`, { headers }));
    expect([path, response.status]).toEqual([path, 200]);
    return (await response.json()) as T;
  };
  return { sql, get };
}

const stored = (table: string) => frozen.rows.filter(([name]) => name === table).length;

describe("records written with repository references stay readable (#250)", () => {
  test("every hash and signature verifies, with references and without", async () => {
    const { get } = open();
    const { types, next } = await get<{ types: Record<string, Tally>; next: string | null }>("/v1/events/verify");
    expect(next).toBeNull();
    const counts = Object.entries(types).map(([name, t]) => [name, t.verified, t.failed, t.failedIds]);
    expect(counts).toEqual([
      ["events", stored("events"), 0, []],
      ["verdicts", stored("verdicts"), 0, []],
      ["seals", stored("seals"), 0, []],
      ["delegations", stored("delegations"), 0, []],
      ["waivers", stored("seal_waivers"), 0, []],
      ["withdrawals", stored("seal_waiver_revocations"), 0, []],
    ]);
    // A withdrawal holds no reference of its own, so it is the one type with neither count.
    for (const type of ["events", "verdicts", "seals", "delegations", "waivers"]) {
      const { withRefs, withoutRefs } = types[type]!;
      expect([type, withRefs! > 0, withoutRefs! > 0]).toEqual([type, true, true]);
    }
  });

  test("the whole chain verifies from the first event", () => {
    const events = new EventLog(open().sql, () => frozen.org).range(0, 1000);
    expect(events.length).toBe(stored("events"));
    expect(verifyRange(events, genesisHash(frozen.org))).toEqual({ ok: true, count: events.length });
  });

  // Later versions may add fields to a rebuild, never lose or change one.
  test.each(["delegations", "seals", "verdicts"] as const)("%s rebuild as they did", async (kind) => {
    const rebuilt = await open().get<object>(`/internal/${kind}/?rebuild`);
    expect(Object.keys(frozen.rebuilt[kind]).length).toBeGreaterThan(0);
    expect(rebuilt).toMatchObject(frozen.rebuilt[kind]);
  });
});
