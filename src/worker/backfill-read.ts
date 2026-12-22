import { storedNames } from "@/worker/stored-names.ts";
import type { SpendSql } from "@/worker/spend.ts";
import type { ReportKv } from "@/worker/stored-records.ts";

/** EVERY_MS is the least time between two of an org's reports, longer than one report's GitHub reads can take. */
const EVERY_MS = 60_000;

/** gates holds, per object, whether a report is being collected and when the next may start. */
const gates = new WeakMap<object, { running: boolean; next: number }>();

/**
 * handleBackfillRead answers with the stored names, or 429 while a report is being collected or within a minute of the
 * last one. The wait is kept in memory, so that the report writes nothing.
 */
export async function handleBackfillRead(storage: { sql: SpendSql; kv: ReportKv }): Promise<Response> {
  const gate = gates.get(storage) ?? { running: false, next: 0 };
  gates.set(storage, gate);
  if (gate.running || Date.now() < gate.next) return Response.json({ error: "too soon" }, { status: 429 });
  gate.running = true;
  try {
    return Response.json(await storedNames(storage.sql, storage.kv));
  } finally {
    gate.running = false;
    gate.next = Date.now() + EVERY_MS;
    // A pending timer keeps the object in memory, and the wait with it.
    setTimeout(() => {}, EVERY_MS);
  }
}
