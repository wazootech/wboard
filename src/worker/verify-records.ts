import { verified } from "@/core/delegation/sign.ts";
import type { Delegation, DelegationTerms } from "@/core/delegation/types.ts";
import { type Canonical, canonicalize } from "@/core/log/canonical.ts";
import { EVENT_SCHEMA_VERSION } from "@/core/log/enums.ts";
import { genesisHash, sensitiveDigest } from "@/core/log/hash.ts";
import type { LogEvent } from "@/core/log/types.ts";
import { verifyRange } from "@/core/log/verify.ts";
import type { SpendSql } from "@/worker/spend.ts";
import { type Checked, type Keys, read, type RecordType, type Row } from "@/worker/verify-types.ts";
import { WAIVER_TYPES } from "@/worker/waiver-verify.ts";
import { checkSeal, checkVerdict } from "@/worker/verify-hashed.ts";

/** redacted is true when the log holds a tombstone for event `seq`, the only way its sensitive fields may be gone. */
function redacted(sql: SpendSql, seq: number): boolean {
  const rows = sql.exec(
    `SELECT 1 FROM events WHERE kind = 'redaction_tombstone_recorded'
     AND json_extract(envelope, '$.subject.supersedes_seq') = ?`,
    seq,
  );
  return rows.toArray().length > 0;
}

function event(row: Row, { sql, org }: Keys): Checked {
  const seq = Number(row.pos);
  const stored = read<LogEvent>(row, "envelope");
  const anchor = seq === 1 ? genesisHash(org) : String(row.before);
  const chained =
    stored.schema_version === EVENT_SCHEMA_VERSION &&
    stored.event_hash === row.event_hash &&
    stored.prev_hash === row.prev_hash &&
    verifyRange([stored], anchor).ok;
  const digest = stored.sensitive_digest;
  const kept =
    row.fields === null
      ? digest === null || redacted(sql, seq)
      : sensitiveDigest(String(row.salt), read(row, "fields")) === digest;
  return { ok: chained && kept, refs: stored.subject.repo_id !== undefined };
}

const reference = (terms: DelegationTerms) => canonicalize((terms.workItemRef ?? null) as unknown as Canonical);

/** RECORD_TYPES is every stored record that carries a hash or a signature, in the order they are checked. */
export const RECORD_TYPES: RecordType[] = [
  {
    name: "events",
    table: "events",
    select: `SELECT e.seq AS pos, e.envelope, e.event_hash, e.prev_hash, s.salt, s.fields, p.event_hash AS before
      FROM events e LEFT JOIN event_sensitive s ON s.seq = e.seq LEFT JOIN events p ON p.seq = e.seq - 1
      WHERE e.seq > ? ORDER BY e.seq LIMIT ?`,
    id: (row) => `evt_${Number(row.pos)}`,
    check: event,
  },
  {
    name: "verdicts",
    table: "verdicts",
    select: "SELECT rowid AS pos, id, content_hash, detail FROM verdicts WHERE rowid > ? ORDER BY rowid LIMIT ?",
    id: (row) => String(row.id),
    check: checkVerdict,
  },
  {
    name: "seals",
    table: "seals",
    select: "SELECT rowid AS pos, id, content_hash, detail FROM seals WHERE rowid > ? ORDER BY rowid LIMIT ?",
    id: (row) => String(row.id),
    check: checkSeal,
  },
  {
    name: "delegations",
    table: "delegations",
    select: "SELECT rowid AS pos, id, detail FROM delegations WHERE rowid > ? ORDER BY rowid LIMIT ?",
    id: (row) => String(row.id),
    check: (row, keys) => {
      const record = read<Delegation>(row);
      const signed = record.id === row.id && record.org === keys.org && verified(keys.delegation, record);
      // Only the granted terms are signed. Nothing narrows the reference, so the effective one equals it.
      const ok = signed && reference(record.effective) === reference(record.granted);
      return { ok, refs: record.granted.workItemRef !== undefined };
    },
  },
  ...WAIVER_TYPES,
];
