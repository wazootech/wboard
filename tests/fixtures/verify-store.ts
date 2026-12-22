/** An org's database of hashed records, and the verify route over it (#496). */
import { expect, spyOn } from "bun:test";
import type { DurableObjectState } from "@cloudflare/workers-types";
import { signatureOf, signingKey, termsHash } from "@/core/delegation/sign.ts";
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
import { type Tally } from "@/worker/verify-route.ts";
import { createWaiverTables, saveWaiver } from "@/worker/waiver-rows.ts";
import { signedDelegation } from "./delegation-fixture.ts";
import { draft } from "./event-draft.ts";
import { goldenEvent, goldenSeal, goldenTerms, goldenVerdict, goldenWaiver, registerGolden } from "./golden-records.ts";
import { memorySql, SEEDED } from "./memory-sql.ts";

/** SECRET signs the stored records. */
export const SECRET = "ef".repeat(32);
/** WAIVER is the stored waiver's ID. */
export const WAIVER = "waiver_00000000-0000-4000-8000-000000000001";

/** stored is an org's database holding every hashed record type, with and without a repository reference. */
export function stored() {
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

/** ask sends the route one request. */
export function ask(sql: ReturnType<typeof memorySql>, query = "", token = "owner", method = "GET") {
  const kv = { get: () => undefined, put: () => expect.unreachable("wrote"), list: () => [], delete: () => false };
  const storage = { sql, transactionSync: sql.transactionSync, kv, setAlarm() {}, deleteAlarm() {} };
  const state = { storage, getWebSockets: () => [], acceptWebSocket() {} } as unknown as DurableObjectState;
  const headers: Record<string, string> = { [ORG_HEADER]: "acme" };
  if (token) headers.authorization = `Bearer ${token}`;
  const url = `https://presence.internal/v1/events/verify${query}`;
  return new PresenceObject(state, { SESSION_SECRET: SECRET }).fetch(new Request(url, { method, headers }));
}

/** Answer is one page of the verify route. */
export interface Answer {
  types: Record<string, Tally>;
  next: string | null;
}
/** check asks as an owner and reads the answer. */
export const check = async (sql: ReturnType<typeof memorySql>, query = "") =>
  (await (await ask(sql, query)).json()) as Answer;
/** failed names every failed record of an answer. */
export const failed = (answer: Answer) =>
  Object.entries(answer.types).flatMap(([type, tally]) => tally.failedIds.map((id) => `${type} ${id}`));

/** change rewrites one column behind the append-only triggers, as a damaged store would. */
export function change(sql: ReturnType<typeof memorySql>, table: string, set: string, where = "1 = 1") {
  for (const row of sql.exec("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ?", table).toArray())
    sql.exec(`DROP TRIGGER ${String(row.name)}`);
  sql.exec(`UPDATE ${table} SET ${set} WHERE ${where}`);
}

/** fakeGitHub answers membership reads for tokens named by role. */
export function fakeGitHub(): void {
  spyOn(globalThis, "fetch").mockImplementation((async (_url: unknown, init?: RequestInit) => {
    const token = new Headers(init?.headers).get("authorization") ?? "";
    if (token.includes("stranger")) return new Response("no", { status: 404 });
    return Response.json({ role: token.includes("owner") ? "admin" : "member", state: "active" });
  }) as typeof fetch);
}
