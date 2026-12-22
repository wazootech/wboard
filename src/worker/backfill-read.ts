import type { Cutoff } from "@/core/scm/stored-names.ts";
import { storedNames } from "@/worker/stored-names.ts";
import type { SpendSql } from "@/worker/spend.ts";
import type { ReportKv } from "@/worker/stored-records.ts";

/** EVERY_MS is the least time between two of an org's reports, longer than one report's GitHub reads can take. */
const EVERY_MS = 60_000;

/** gates holds, per object, whether a report is being collected and when the next may start. */
const gates = new WeakMap<object, { running: boolean; next: number }>();

/**
 * handleBackfillRead answers with the stored names, or 429 while a report is being collected or within a minute of the
 * last one. The wait is kept in memory, so that the report writes nothing. An approval passes the cutoff of the list it
 * saw, and builds it again without the wait.
 */
export async function handleBackfillRead(
  request: Request,
  storage: { sql: SpendSql; kv: ReportKv },
): Promise<Response> {
  const asked = new URL(request.url).searchParams.get("cutoff");
  const cutoff = asked === null ? undefined : (JSON.parse(asked) as Cutoff);
  const gate = gates.get(storage) ?? { running: false, next: 0 };
  gates.set(storage, gate);
  if (gate.running || (!cutoff && Date.now() < gate.next)) return Response.json({ error: "too soon" }, { status: 429 });
  gate.running = true;
  try {
    return Response.json(await storedNames(storage.sql, storage.kv, { cutoff }));
  } finally {
    gate.running = false;
    if (!cutoff) {
      gate.next = Date.now() + EVERY_MS;
      // A pending timer keeps the object in memory, and the wait with it.
      setTimeout(() => {}, EVERY_MS);
    }
  }
}
