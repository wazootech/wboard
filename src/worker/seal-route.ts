import type { ReadEvent } from "@/core/log/types.ts";
import type { CheckpointSeal } from "@/core/seal/types.ts";
import type { EventLog } from "@/worker/event-log.ts";
import { SealEvents } from "@/worker/seal-events.ts";
import { SealStore } from "@/worker/seal-store.ts";
import type { SpendSql } from "@/worker/spend.ts";

/** SEALS_PATH is where the Worker reads and writes an org's checkpoint seals. It is never routed from outside. */
export const SEALS_PATH = "/internal/seals/";

/** openSeals makes an org's seal store, logging in the transaction of each write. */
export function openSeals(sql: SpendSql, log: EventLog): SealStore {
  return new SealStore(sql, new SealEvents(log));
}

const opened = new WeakMap<object, SealStore>();

/** handleSealsAt opens the org's seal store once per SQL storage, then answers the request. */
export function handleSealsAt(request: Request, sql: SpendSql, log: EventLog): Promise<Response> {
  const store = opened.get(sql) ?? openSeals(sql, log);
  opened.set(sql, store);
  return handleSeals(request, store, log);
}

const json = (status: number, body: unknown) => Response.json(body, { status });

/** sealEvents reads the log page by page, keeping only checkpoint events, without their sensitive fields. */
function sealEvents(log: EventLog): ReadEvent[] {
  const out: ReadEvent[] = [];
  let after = 0;
  for (let page = log.range(after, 1000); page.length; page = log.range(after, 1000)) {
    after = page.at(-1)?.seq ?? after;
    for (const event of page) if (String(event.kind).startsWith("checkpoint_")) out.push({ ...event, sensitive: null });
  }
  return out;
}

/**
 * handleSeals answers `/internal/seals/`:
 *
 * - `GET ?run=<id>` lists a run's seals, oldest first; `GET <id>?superseded-by` reads the seal that replaced one.
 * - `GET ?since` reads when seals began; `GET ?unsettled=<adapter>&from=<ms>` lists ended write runs still to seal.
 * - `GET ?rebuild` returns every run's settlement rebuilt from the log and the table alone.
 * - `POST` with a seal stores it (a repeat that learns nothing returns the latest seal).
 *
 * A refusal is a 409 with its reason.
 */
export async function handleSeals(request: Request, store: SealStore, log: EventLog): Promise<Response> {
  const url = new URL(request.url);
  try {
    const id = decodeURIComponent(url.pathname.slice(SEALS_PATH.length));
    if (request.method === "GET" && id === "") {
      const run = url.searchParams.get("run");
      if (run) return json(200, store.forRun(run));
      if (url.searchParams.has("since")) return json(200, { since: store.since() });
      const adapter = url.searchParams.get("unsettled");
      if (adapter) return json(200, store.unsettled(adapter, Number(url.searchParams.get("from") ?? 0)));
      if (url.searchParams.has("rebuild")) return json(200, store.rebuild(sealEvents(log)));
      return json(400, { error: "name a run or ask for rebuild" });
    }
    if (request.method === "GET") return json(200, store.supersededBy(id) ?? null);
    if (request.method === "POST" && id === "")
      return json(200, store.capture((await request.json()) as CheckpointSeal));
    return json(405, { error: "method not allowed" });
  } catch (error) {
    return json(409, { error: error instanceof Error ? error.message : String(error) });
  }
}
