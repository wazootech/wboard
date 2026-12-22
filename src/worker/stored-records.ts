import type { Cutoff, RecordKind } from "@/core/scm/stored-names.ts";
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
  /** key pages a table that replaces its rows, which moves them; its time cuts it instead of a row position. */
  key?: string;
}

const SOURCES: Source[] = [
  { kind: "delegations", table: "delegations", at: "NULL", refs: ["work_item"], json: "detail" },
  { kind: "runs", table: "sessions", at: "started_at", refs: ["task"], json: "detail" },
  { kind: "spend", table: "spend", at: "started_at", refs: ["task"], json: "detail", key: "session" },
  { kind: "verdicts", table: "verdicts", at: "recorded_at", refs: ["work_item", "pull_request"], json: "detail" },
  { kind: "seals", table: "seals", at: "captured_at", json: "detail" },
  { kind: "events", table: "events", at: "recorded_at", refs: ["work_item"], json: "envelope" },
  { kind: "messages", table: "messages", at: "created_at", refs: ["sender", "recipient"], key: "id" },
  { kind: "waivers", table: "seal_waivers", at: "signed_at", json: "detail" },
  { kind: "waivers", table: "seal_waiver_revocations", at: "NULL", json: "detail" },
];

/** PAGE is how many records are read before other requests get a turn. */
export const PAGE = 200;

/** turn lets the object's other requests run. */
export const turn = () => new Promise<void>((done) => setTimeout(done, 0));

/** ReportKv is the object's key-value storage as the report reads it. */
export interface ReportKv {
  get<T>(key: string): T | undefined;
  list<T>(options: { prefix: string; limit?: number; startAfter?: string }): Iterable<[string, T]>;
}

const hasTable = (sql: SpendSql, table: string) =>
  sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", table).toArray().length > 0;

/** takeCutoff is the cutoff of a report that starts now. It only reads. */
export function takeCutoff(sql: SpendSql, at: number): Cutoff {
  const rows: Cutoff["rows"] = {};
  for (const { table, key } of SOURCES) {
    if (key || !hasTable(sql, table)) continue;
    const [last] = sql.exec(`SELECT MAX(rowid) AS n FROM ${table}`).toArray() as { n: number | null }[];
    rows[table] = last?.n ?? 0;
  }
  return { at, rows };
}

type Entry<K> = [K, StoredRecord | undefined];

/** paged hands `take` at most `limit` records, a page at a time, and says so when there were more. */
async function paged<K>(
  what: string,
  limit: number,
  start: K,
  next: (after: K, size: number) => Entry<K>[],
  take: (record: StoredRecord) => void,
): Promise<string | undefined> {
  let [after, read] = [start, 0];
  for (;;) {
    const size = Math.min(PAGE, limit - read + 1);
    const page = next(after, size);
    for (const [key, record] of page) {
      if (read++ === limit) return `${what}: only ${limit} records were read`;
      if (record) take(record);
      after = key;
    }
    if (page.length < size) return undefined;
    await turn();
  }
}

/** tablePage reads the rows of one table after a key, up to the cutoff. */
function tablePage(sql: SpendSql, source: Source, cutoff: Cutoff) {
  const { kind, table, at, refs = [], json, key = "rowid" } = source;
  const columns = [`${key} AS k`, `${at} AS at`, ...refs, ...(json ? [`${json} AS json`] : [])].join(", ");
  const [bound, top] = source.key ? [at, cutoff.at] : ["rowid", cutoff.rows[table] ?? 0];
  const query = `SELECT ${columns} FROM ${table} WHERE ${key} > ? AND ${bound} <= ? ORDER BY ${key} LIMIT ?`;
  return (after: string | number, size: number): Entry<string | number>[] =>
    (sql.exec(query, after, top, size).toArray() as Record<string, unknown>[]).map((row) => [
      row.k as string | number,
      { kind, at: row.at, refs: refs.map((ref) => row[ref]), json: row.json },
    ]);
}

/** future says so when a table cut by time holds rows dated after now, which the report leaves out. */
function future(sql: SpendSql, { table, at, key }: Source): string | undefined {
  if (!key) return undefined;
  const [row] = sql.exec(`SELECT COUNT(*) AS n FROM ${table} WHERE ${at} > ?`, Date.now()).toArray() as { n: number }[];
  return row!.n > 0 ? `${table}: ${row!.n} records are dated in the future and were not read` : undefined;
}

/**
 * eachRecord hands `take` every record up to the cutoff that can name a repository, at most `limit` of a table or key,
 * and writes nothing: it makes no table. It returns what had more.
 */
export async function eachRecord(
  sql: SpendSql,
  kv: ReportKv,
  cutoff: Cutoff,
  limit: number,
  take: (record: StoredRecord) => void,
): Promise<string[]> {
  const cut: (string | undefined)[] = [];
  for (const source of SOURCES) {
    if (!hasTable(sql, source.table)) continue;
    const start: string | number = source.key ? "" : 0;
    cut.push(await paged(source.table, limit, start, tablePage(sql, source, cutoff), take), future(sql, source));
  }
  const leases = (kv.get<{ claimedAt?: number }[]>("records") ?? []).filter((l) => !((l.claimedAt ?? 0) > cutoff.at));
  const lease = (after: number, size: number): Entry<number>[] =>
    leases
      .slice(after, after + size)
      .map((l, i) => [after + i + 1, { kind: "presence", at: l.claimedAt, refs: [], json: l }]);
  cut.push(await paged("presence", limit, 0, lease, take));
  const host = (startAfter: string, size: number): Entry<string>[] =>
    [...kv.list<{ sentAt?: number; lastAt?: number }>({ prefix: "hostrun:", startAfter, limit: size })].map(
      ([key, run]) => {
        const at = run.sentAt ?? run.lastAt;
        return [key, (at ?? 0) > cutoff.at ? undefined : { kind: "host_runs", at, refs: [], json: run }];
      },
    );
  cut.push(await paged("host runs", limit, "hostrun:", host, take));
  return cut.filter((what) => what !== undefined);
}
