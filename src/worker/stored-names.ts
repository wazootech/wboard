import {
  collectNames,
  type Found,
  type KnownRepository,
  type NamedRecords,
  referenceName,
  type RecordKind,
  type StoredName,
} from "@/core/scm/stored-names.ts";
import type { SpendSql } from "@/worker/spend.ts";
import { type ReportKv, type StoredRecord, storedRecords } from "@/worker/stored-records.ts";

/** StoredNames is every repository name in the org's records, and what could not be covered. */
export interface StoredNames {
  names: NamedRecords[];
  cut: string[];
  /** unreadable counts, by kind, the records that hold something in a name's place that is not one. */
  unreadable: Partial<Record<RecordKind, number>>;
}

/** LIMITS bound one report. */
export const LIMITS = { records: 20_000, names: 500 };

/** namesOf reads one record's names. Columns that are references must parse; a session or person address is skipped. */
function namesOf({ kind, refs, json }: StoredRecord): Found {
  const found: Found = { names: new Set(), unreadable: false };
  for (const ref of refs) {
    const text = String(ref ?? "");
    const name = referenceName(text);
    if (name) found.names.add(name);
    else if (kind !== "messages" || text.startsWith("task:")) found.unreadable ||= text !== "";
  }
  try {
    collectNames(typeof json === "string" ? JSON.parse(json) : json, found);
  } catch {
    found.unreadable = true;
  }
  return found;
}

/** timeOf is a record's own time, from its column or else from its JSON, or null when it has none. */
function timeOf({ at, json }: StoredRecord): number | null {
  if (Number.isSafeInteger(at)) return at as number;
  if (typeof json !== "string") return null;
  try {
    const { draftedAt, grantedAt, signedAt } = JSON.parse(json) as Record<string, unknown>;
    const time = draftedAt ?? grantedAt ?? signedAt;
    return Number.isSafeInteger(time) ? (time as number) : null;
  } catch {
    return null;
  }
}

/** registryOf is what the registry knows under a name. It reads no table that is not there. */
function registryOf(sql: SpendSql, name: string): Pick<NamedRecords, "runs" | "seen"> {
  const table = sql.exec("SELECT 1 FROM sqlite_master WHERE name = 'repository_runs'").toArray();
  if (table.length === 0) return { runs: [], seen: [] };
  const rows = (query: string) => sql.exec(query, name).toArray() as Record<string, unknown>[];
  const bound = `JOIN repository_bindings b ON b.repo_id = n.repo_id AND b.kind = 'github' AND b.instance = 'github.com'`;
  const runs = rows(`SELECT n.repo_id AS repo, b.binding_id AS id, COUNT(*) AS count FROM repository_runs n ${bound}
    WHERE lower(n.asked_name) = ? GROUP BY n.repo_id ORDER BY n.repo_id`);
  const seen = rows(`SELECT DISTINCT n.repo_id AS repo, b.binding_id AS id FROM repository_names n ${bound}
    WHERE n.name_key = ? ORDER BY n.repo_id`);
  return { runs: runs as unknown as NamedRecords["runs"], seen: seen as unknown as KnownRepository[] };
}

/** storedNames lists every repository name in the org's records, in name order. It only reads. */
export function storedNames(sql: SpendSql, kv: ReportKv, limits = LIMITS): StoredNames {
  const { records, cut } = storedRecords(sql, kv, limits.records);
  const names = new Map<string, StoredName>();
  const unreadable: StoredNames["unreadable"] = {};
  for (const record of records) {
    const found = namesOf(record);
    if (found.unreadable) unreadable[record.kind] = (unreadable[record.kind] ?? 0) + 1;
    const at = timeOf(record);
    for (const name of found.names) {
      const entry = names.get(name) ?? { name, uses: {}, oldest: null, newest: null, undated: false };
      names.set(name, entry);
      entry.uses[record.kind] = (entry.uses[record.kind] ?? 0) + 1;
      // A withdrawal names no time of its own, and follows a waiver that has one.
      if (at === null) entry.undated = true;
      else {
        entry.oldest = Math.min(entry.oldest ?? at, at);
        entry.newest = Math.max(entry.newest ?? at, at);
      }
    }
  }
  const sorted = [...names.values()].sort((a, b) => (a.name < b.name ? -1 : 1));
  if (sorted.length > limits.names) cut.push(`names: only the first ${limits.names} of ${sorted.length} are listed`);
  return { names: sorted.slice(0, limits.names).map((n) => ({ ...n, ...registryOf(sql, n.name) })), cut, unreadable };
}
