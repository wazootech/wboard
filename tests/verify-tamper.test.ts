import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { signatureOf, signingKey } from "@/core/delegation/sign.ts";
import { contentHashOf } from "@/core/seal/hash.ts";
import { revocationKey, signRevocation } from "@/core/seal/revocation.ts";
import type { CheckpointSeal } from "@/core/seal/types.ts";
import { signWaiver, waiverKey } from "@/core/seal/waiver.ts";
import { verdictContentHash } from "@/core/verdict/hash.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import { EventLog } from "@/worker/event-log.ts";
import { saveWaiver } from "@/worker/waiver-rows.ts";
import { signedDelegation } from "./fixtures/delegation-fixture.ts";
import { draft } from "./fixtures/event-draft.ts";
import { goldenWaiver } from "./fixtures/golden-records.ts";
import { memorySql, SEEDED } from "./fixtures/memory-sql.ts";
import { change, check, failed, fakeGitHub, SECRET, stored, WAIVER } from "./fixtures/verify-store.ts";

beforeEach(fakeGitHub);
afterEach(() => mock.restore());

const OTHER = "waiver_00000000-0000-4000-8000-000000000002";
const by = "prof_00000000-0000-4000-8000-000000000042";

/** after tampers with a fresh store and names what then fails. */
async function after(table: string, set: string, where?: string): Promise<string[]> {
  const { sql } = stored();
  change(sql, table, set, where);
  return failed(await check(sql));
}

test.each([
  [
    "a verdict under an ID that is not its hash",
    "verdicts",
    "vrd_x",
    "id = 'vrd_x', detail = json_set(detail, '$.id', 'vrd_x')",
  ],
  ["a verdict in another ID column", "verdicts", "vrd_x", "id = 'vrd_x'"],
  ["a seal in another ID column", "seals", "seal_x", "id = 'seal_x'"],
  ["a delegation in another ID column", "delegations", "dlg_x", "id = 'dlg_x'"],
])("%s fails", async (_what, table, id, set) => {
  const where = table === "delegations" ? "id = 'dlg_1'" : "rowid = 1";
  expect(await after(table, set, where)).toEqual([`${table} ${id}`]);
});

test("a seal whose own content hash differs from the column fails", async () => {
  const set = "detail = json_set(detail, '$.contentHash', 'x')";
  expect(await after("seals", set, "rowid = 1")).toEqual(["seals seal_1"]);
});

test("a waiver in another ID column fails, and so does the withdrawal that no longer finds it", async () => {
  expect(await after("seal_waivers", `id = '${OTHER}'`)).toEqual([`waivers ${OTHER}`, `withdrawals ${WAIVER}`]);
});

/** forOther rewrites the first row of a hashed table as another org's record, whose hashes all agree. */
async function forOther(table: "verdicts" | "seals"): Promise<[string, string[]]> {
  const { sql } = stored();
  const row = sql.exec(`SELECT detail FROM ${table} WHERE rowid = 1`).toArray()[0];
  const record = { ...(JSON.parse(String(row?.detail)) as VerdictRecord | CheckpointSeal), org: "other" };
  const hash =
    table === "seals" ? contentHashOf(record as CheckpointSeal) : verdictContentHash(record as VerdictRecord);
  const id = table === "seals" ? record.id : `vrd_${hash}`;
  const detail = JSON.stringify({ ...record, id, ...(table === "seals" && { contentHash: hash }) });
  change(sql, table, `id = '${id}', content_hash = '${hash}', detail = '${detail}'`, "rowid = 1");
  return [`${table} ${id}`, failed(await check(sql))];
}

test.each(["verdicts", "seals"] as const)(
  "a record of %s for another org fails, though its hashes agree",
  async (table) => {
    const [name, found] = await forOther(table);
    expect(found).toEqual([name]);
  },
);

test("a delegation signed for another org fails", async () => {
  const forged = signedDelegation(SECRET, "other", "dlg_1", "acme/app#7");
  const signed = { ...forged, signature: signatureOf(signingKey(SECRET), forged) };
  const set = `detail = '${JSON.stringify(signed)}'`;
  expect(await after("delegations", set, "id = 'dlg_1'")).toEqual(["delegations dlg_1"]);
});

test("a waiver signed for another org fails", async () => {
  const { why: _why, ...signed } = signWaiver(waiverKey(SECRET), { ...goldenWaiver(true), org: "other" });
  expect(await after("seal_waivers", `detail = '${JSON.stringify(signed)}'`)).toEqual([`waivers ${WAIVER}`]);
});

test.each([
  ["another org", { org: "other" }],
  ["another run", { runId: "ws_2" }],
  ["another waiver", { waiverId: OTHER }],
])("a withdrawal signed for %s fails", async (_what, other) => {
  const body = { id: "r1", org: "acme", runId: "ws_1", waiverId: WAIVER, signedAt: 7, withdrawnBy: by, ...other };
  const signed = signRevocation(revocationKey(SECRET), body);
  const set = `detail = '${JSON.stringify(signed)}'`;
  expect(await after("seal_waiver_revocations", set)).toEqual([`withdrawals ${WAIVER}`]);
});

test("a withdrawal is checked against the run of its own waiver, not another", async () => {
  const { sql } = stored();
  const second = { ...goldenWaiver(true), id: OTHER, runId: "ws_2", sealId: "seal_2" } as const;
  saveWaiver(sql, signWaiver(waiverKey(SECRET), second));
  const answer = await check(sql);
  expect(answer.types.withdrawals).toEqual({ verified: 1, failed: 0, failedIds: [] });
});

test("an event chain started for another org fails", async () => {
  const sql = memorySql();
  sql.exec("DELETE FROM delegations WHERE id = ?", SEEDED);
  new EventLog(sql, () => "other").append(draft());
  expect(failed(await check(sql))).toEqual(["events evt_1"]);
});

// Only a redaction tombstone excuses sensitive fields that are gone.
test("a redaction whose tombstone is filed as another kind fails the event it emptied", async () => {
  const set = "kind = 'run_state_changed'";
  expect(await after("events", set, "kind = 'redaction_tombstone_recorded'")).toEqual(["events evt_3"]);
});
