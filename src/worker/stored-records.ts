import type { RecordKind } from "@/core/scm/stored-names.ts";
import type { SpendSql } from "@/worker/spend.ts";

/** Row is one stored record as the report reads it. */
export interface StoredRecord {
  kind: RecordKind;
  at: unknown;
  /** refs are the columns that hold a reference. */
  refs: unknown[];
  /** json is the record's stored JSON, or a value already parsed; undefined for none. */
  json?: unknown;
}

/** Source is one table: its time, its reference columns, and its JSON. Messages have no JSON, so no body is read. */
interface Source {
  kind: RecordKind;
  table: string;
  at: string;
  refs?: string[];
  json?: string;
}

const SOURCES: Source[] = [
  { kind: "delegations", table: "delegations", at: "NULL", refs: ["work_item"], json: "detail" },
  { kind: "runs", table: "sessions", at: "started_at", refs: ["task"], json: "detail" },
  { kind: "spend", table: "spend", at: "started_at", refs: ["task"], json: "detail" },
  { kind: "verdicts", table: "verdicts", at: "recorded_at", refs: ["work_item", "pull_request"], json: "detail" },
  { kind: "seals", table: "seals", at: "captured_at", json: "detail" },
  { kind: "events", table: "events", at: "recorded_at", refs: ["work_item"], json: "envelope" },
  { kind: "messages", table: "messages", at: "created_at", refs: ["sender", "recipient"] },
  { kind: "waivers", table: "seal_waivers", at: "signed_at", json: "detail" },
  { kind: "waivers", table: "seal_waiver_revocations", at: "NULL", json: "detail" },
];

/** ReportKv is the object's key-value storage as the report reads it. */
export interface ReportKv {
  get<T>(key: string): T | undefined;
  list<T>(options: { prefix: string; limit?: number }): Iterable<[string, T]>;
}

/**
 * storedRecords reads the oldest `limit` records of every table and key that can name a repository, and writes nothing:
 * it makes no table. `cut` lists what had more, so what is left out is the newest.
 */
export function storedRecords(sql: SpendSql, kv: ReportKv, limit: number) {
  const records: StoredRecord[] = [];
  const cut: string[] = [];
  const keep = (rows: StoredRecord[], what: string) => {
    if (rows.length > limit) cut.push(`${what}: only the oldest ${limit} records were read`);
    for (const row of rows.slice(0, limit)) records.push(row);
  };
  for (const { kind, table, at, refs = [], json } of SOURCES) {
    const known = sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", table).toArray();
    if (known.length === 0) continue;
    const columns = [`${at} AS at`, ...refs, ...(json ? [`${json} AS json`] : [])].join(", ");
    const rows = sql.exec(`SELECT ${columns} FROM ${table} ORDER BY rowid LIMIT ?`, limit + 1).toArray();
    keep(
      rows.map((row: Record<string, unknown>) => ({ kind, at: row.at, refs: refs.map((r) => row[r]), json: row.json })),
      table,
    );
  }
  const leases = kv.get<{ claimedAt?: number }[]>("records") ?? [];
  keep(
    leases.map((lease) => ({ kind: "presence", at: lease.claimedAt, refs: [], json: lease })),
    "presence",
  );
  const hosts = [...kv.list<{ sentAt?: number; lastAt?: number }>({ prefix: "hostrun:", limit: limit + 1 })];
  keep(
    hosts.map(([, run]) => ({ kind: "host_runs", at: run.sentAt ?? run.lastAt, refs: [], json: run })),
    "host runs",
  );
  return { records, cut };
}
