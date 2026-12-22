import { collectNames, type Cutoff, type Found, type StoredName, type StoredNames } from "@/core/scm/stored-names.ts";
import { GITHUB_RULES, referenceName } from "@/core/scm/github.ts";
import type { SpendSql } from "@/worker/spend.ts";
import { eachRecord, type ReportKv, type StoredRecord, takeCutoff } from "@/worker/stored-records.ts";
import { readRegistry } from "@/worker/stored-registry.ts";

/** LIMITS bound one report. */
export const LIMITS = { records: 20_000, names: 500 };

/** Read is one record's names and own time. */
interface Read extends Found {
  at: number | null;
}

/** readRecord reads one record. Columns that are references must parse; a session or person address is skipped. */
function readRecord({ kind, at, refs, json }: StoredRecord): Read {
  const read: Read = { names: new Set(), unreadable: false, at: Number.isSafeInteger(at) ? (at as number) : null };
  for (const ref of refs) {
    const text = String(ref ?? "");
    const name = referenceName(text);
    if (name) read.names.add(name);
    else if (kind !== "messages" || text.startsWith("task:")) read.unreadable ||= text !== "";
  }
  try {
    const value: unknown = typeof json === "string" ? JSON.parse(json) : json;
    collectNames(value, read);
    const { draftedAt, grantedAt, signedAt } = (value ?? {}) as Record<string, unknown>;
    const own = draftedAt ?? grantedAt ?? signedAt;
    if (read.at === null && Number.isSafeInteger(own)) read.at = own as number;
  } catch {
    read.unreadable = true;
  }
  return read;
}

/** count adds one record that uses a name to that name's totals. */
function count(total: StoredName, kind: StoredRecord["kind"], at: number | null): void {
  total.uses[kind] = (total.uses[kind] ?? 0) + 1;
  // A withdrawal names no time of its own, and follows a waiver that has one.
  if (at === null) total.undated = true;
  else {
    total.oldest = Math.min(total.oldest ?? at, at);
    total.newest = Math.max(total.newest ?? at, at);
  }
}

/**
 * storedNames lists every repository name in the org's records up to the cutoff, in name order. It only reads, keeps
 * totals per name and no record, and lets other requests run between pages.
 */
export async function storedNames(
  sql: SpendSql,
  kv: ReportKv,
  { limits = LIMITS, cutoff = takeCutoff(sql, Date.now()) }: { limits?: typeof LIMITS; cutoff?: Cutoff } = {},
): Promise<StoredNames> {
  const names = new Map<string, StoredName>();
  const unreadable: StoredNames["unreadable"] = {};
  const cut = await eachRecord(sql, kv, cutoff, limits.records, (record) => {
    const read = readRecord(record);
    if (read.unreadable) unreadable[record.kind] = (unreadable[record.kind] ?? 0) + 1;
    for (const name of read.names) {
      const total = names.get(name) ?? { name, uses: {}, oldest: null, newest: null, undated: false };
      names.set(name, total);
      count(total, record.kind, read.at);
    }
  });
  const sorted = [...names.values()].sort((a, b) => (a.name < b.name ? -1 : 1));
  if (sorted.length > limits.names) cut.push(`names: only the first ${limits.names} of ${sorted.length} are listed`);
  const { runs, seen, known } = await readRegistry(sql, cutoff.at, GITHUB_RULES);
  const listed = sorted
    .slice(0, limits.names)
    .map((n) => ({ ...n, runs: runs.get(n.name) ?? [], seen: seen.get(n.name) ?? [] }));
  return { cutoff, names: listed, known, cut, unreadable };
}
