import { signingKey } from "@/core/delegation/sign.ts";
import { bearer } from "@/presence/auth.ts";
import type { SpendSql } from "@/worker/spend.ts";
import { RECORD_TYPES } from "@/worker/verify-records.ts";
import type { Checked, Keys, RecordType } from "@/worker/verify-types.ts";
import { settlementKeys } from "@/worker/waiver-verify.ts";

/** PAGE is the most records one request checks, so the org's object is never busy for long. */
export const PAGE = 1000;
/** MAX_FAILED_IDS is the most failed IDs one answer names for a record type; `failed` counts them all. */
export const MAX_FAILED_IDS = 100;

/** VerifyDeps is what the verify route reads. It has no way to write. */
export interface VerifyDeps {
  org: () => string;
  sql: SpendSql;
  secret?: string;
  isOwner: (token: string) => Promise<boolean>;
}

/** Tally is one record type's counts in one answer. */
export interface Tally {
  verified: number;
  failed: number;
  failedIds: string[];
  withRefs?: number;
  withoutRefs?: number;
}

const json = (status: number, body: unknown) => Response.json(body, { status });

/** count adds one record to its type's tally. A record that cannot be read or checked failed. */
function count(tally: Tally, type: RecordType, row: Record<string, unknown>, keys: Keys): void {
  let result: Checked;
  try {
    result = type.check(row, keys);
  } catch {
    result = { ok: false };
  }
  if (result.ok) tally.verified += 1;
  else if (++tally.failed <= MAX_FAILED_IDS) tally.failedIds.push(type.id(row));
  if (result.refs === undefined) return;
  tally.withRefs = (tally.withRefs ?? 0) + Number(result.refs);
  tally.withoutRefs = (tally.withoutRefs ?? 0) + Number(!result.refs);
}

/** page checks up to `limit` records after the cursor, and says where the next page starts. */
function page(keys: Keys, from: number, after: number, limit: number) {
  const types: Record<string, Tally> = {};
  const tables = keys.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table'").toArray();
  const made = new Set(tables.map((table) => String(table.name)));
  let left = limit;
  for (const [index, type] of RECORD_TYPES.entries()) {
    const tally: Tally = { verified: 0, failed: 0, failedIds: [] };
    types[type.name] = tally;
    if (index < from || left === 0 || !made.has(type.table)) continue;
    const rows = keys.sql.exec(type.select, index === from ? after : 0, left).toArray();
    for (const row of rows) count(tally, type, row, keys);
    left -= rows.length;
    if (left === 0) return { types, next: `${type.name}:${Number(rows.at(-1)?.pos)}` };
  }
  return { types, next: null };
}

/**
 * handleVerify answers `GET /v1/events/verify?cursor=&limit=` for an org owner: every stored hash and signature
 * recomputed with the functions that wrote it, as counts and failed IDs only. Follow `next` until it is null.
 */
export async function handleVerify(request: Request, deps: VerifyDeps): Promise<Response> {
  const token = bearer(request);
  if (!token) return json(401, { error: "sign in with a GitHub token of an org owner" });
  if (!(await deps.isOwner(token))) return json(403, { error: "only a GitHub org owner verifies the records" });
  if (request.method !== "GET") return json(405, { error: "method not allowed" });
  const { secret } = deps;
  if (!secret) return json(503, { error: "SESSION_SECRET is not set, so signatures cannot be checked" });
  const url = new URL(request.url);
  const [name, position] = url.searchParams.get("cursor")?.split(":") ?? [RECORD_TYPES[0]?.name, "0"];
  const from = RECORD_TYPES.findIndex((type) => type.name === name);
  const limit = Number(url.searchParams.get("limit") ?? PAGE);
  if (from < 0 || !/^\d{1,15}$/.test(position ?? "") || !Number.isInteger(limit) || limit < 1 || limit > PAGE)
    return json(400, { error: "bad cursor or limit" });
  const keys = { sql: deps.sql, org: deps.org(), delegation: signingKey(secret) };
  const all = { ...keys, ...settlementKeys(secret) };
  return json(200, page(all, from, Number(position), limit));
}
