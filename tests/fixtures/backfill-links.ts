import { durableLogSql, EventLog } from "@/worker/event-log.ts";
import { storedLinks } from "@/worker/link-store.ts";
import { saveRun } from "@/worker/run-tables.ts";
import type { Report } from "@/hosted/backfill.ts";
import { ask, later, type World } from "./backfill-world.ts";
import type { session } from "./run-world.ts";
import { BOARD, CSRF } from "./waiver-world.ts";

/** seedRun stores a run; one needs a delegation to exist as it is inserted. */
export function seedRun(w: World, run: ReturnType<typeof session>) {
  w.sql.exec(
    "INSERT INTO delegations (id, work_item, status, delegator, expires_at, detail) VALUES ('dlg_seeded', 'a/b#1', 'granted', 'x', 0, '{}')",
  );
  saveRun(w.sql, run, true);
  w.sql.exec("DELETE FROM delegations");
}

/** HEADERS are what the page sends with a write. */
export const HEADERS = { origin: BOARD, "content-type": "application/json", "x-wboard-token": CSRF };
export const APPROVE = "/api/backfill/approve";
export const WITHDRAW = "/api/backfill/withdraw";

/** post sends a write and reads its answer. */
export async function post(w: World, path: string, body: unknown, headers: Record<string, string> = HEADERS) {
  const answer = await ask(w, path, headers, "POST", true, body);
  return {
    status: answer.status,
    ...(JSON.parse(answer.text) as { message?: string; error?: string; links?: string }),
  };
}

/** seen is what a person's page holds after they opened the report, and what their click would send. */
export async function seen(w: World, names = ["acme/app"]) {
  const { list, cutoff, digest } = JSON.parse((await ask(w)).text) as Report & { list: string };
  later();
  return { list, names, acknowledged: names, cutoff, digest };
}

/** log is the world's event log. */
export const log = (w: World) =>
  new EventLog(durableLogSql({ sql: w.sql, transactionSync: w.sql.transactionSync }), () => "acme");
/** links are the stored links. */
export const links = (w: World) => storedLinks(w.sql);
/** events are the logged decisions. */
export const events = (w: World) =>
  w.sql.exec("SELECT envelope FROM events WHERE kind = 'decision_recorded'").toArray() as { envelope: string }[];
