import { revocationKey, verifiedRevocation, type WaiverRevocation } from "@/core/seal/revocation.ts";
import { type SettlementWaiver, verifiedWaiver, waiverKey } from "@/core/seal/waiver.ts";
import { read, type RecordType } from "@/worker/verify-types.ts";

/** settlementKeys derives the keys a stored waiver and its withdrawal verify under. */
export const settlementKeys = (secret: string) => ({ waiver: waiverKey(secret), revocation: revocationKey(secret) });

/** WAIVER_TYPES is how stored waivers and their withdrawals are read and checked. */
export const WAIVER_TYPES: RecordType[] = [
  {
    name: "waivers",
    table: "seal_waivers",
    select: "SELECT rowid AS pos, id, detail FROM seal_waivers WHERE rowid > ? ORDER BY rowid LIMIT ?",
    id: (row) => String(row.id),
    check: (row, keys) => {
      const record = read<SettlementWaiver>(row);
      const ok = record.id === row.id && record.org === keys.org && verifiedWaiver(keys.waiver, record);
      return { ok, refs: record.scopeRefs !== undefined };
    },
  },
  {
    name: "withdrawals",
    table: "seal_waiver_revocations",
    select: `SELECT r.rowid AS pos, r.waiver_id AS id, r.detail,
      CASE WHEN json_valid(w.detail) THEN json_extract(w.detail, '$.runId') END AS run
      FROM seal_waiver_revocations r LEFT JOIN seal_waivers w ON w.id = r.waiver_id
      WHERE r.rowid > ? ORDER BY r.rowid LIMIT ?`,
    id: (row) => String(row.id),
    check: (row, keys) => {
      const of = { org: keys.org, runId: String(row.run), id: String(row.id) };
      return { ok: verifiedRevocation(keys.revocation, read<WaiverRevocation>(row), of) };
    },
  },
];
