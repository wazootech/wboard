import type { ReadEvent } from "@/core/log/types.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import type { ValidationContext } from "@/core/verdict/validate.ts";
import type { EventLog } from "@/worker/event-log.ts";
import type { SpendSql } from "@/worker/spend.ts";
import { VerdictEvents } from "@/worker/verdict-events.ts";
import { VerdictStore } from "@/worker/verdict-store.ts";
import { INSIDE, ourWords } from "@/backend/our-words.ts";

/** VERDICTS_PATH is where the Worker reads and writes an org's verdicts. It is never routed from outside. */
export const VERDICTS_PATH = "/internal/verdicts/";

/** openVerdicts makes an org's verdict store, logging in the transaction of each write. */
export function openVerdicts(sql: SpendSql, log: EventLog): VerdictStore {
  return new VerdictStore(sql, new VerdictEvents(log));
}

const opened = new WeakMap<object, VerdictStore>();

/** verdictsAt opens the org's verdict store once per SQL storage. */
export function verdictsAt(sql: SpendSql, log: EventLog): VerdictStore {
  const store = opened.get(sql) ?? openVerdicts(sql, log);
  opened.set(sql, store);
  return store;
}

/** handleVerdictsAt opens the org's verdict store once per SQL storage, then answers the request. */
export function handleVerdictsAt(request: Request, sql: SpendSql, log: EventLog): Promise<Response> {
  return handleVerdicts(request, verdictsAt(sql, log), log);
}

const json = (status: number, body: unknown) => Response.json(body, { status });

/** verdictEvents reads the log page by page, keeping only verdict events, without their sensitive fields. */
function verdictEvents(log: EventLog): ReadEvent[] {
  const out: ReadEvent[] = [];
  let after = 0;
  for (let page = log.range(after, 1000); page.length; page = log.range(after, 1000)) {
    after = page.at(-1)?.seq ?? after;
    for (const event of page) if (String(event.kind).startsWith("verdict_")) out.push({ ...event, sensitive: null });
  }
  return out;
}

/**
 * handleVerdicts answers `/internal/verdicts/`:
 *
 * - `GET ?work=<owner/repo#n>` lists a work item's verdicts; add `&pr=` for the one nothing supersedes.
 * - `GET <id>` reads one; `GET <id>?superseded-by` reads the one that replaced it.
 * - `GET ?rebuild` returns each work item's current verdict rebuilt from the log and the table alone.
 * - `POST {record, context}` appends a verdict.
 *
 * A refusal is a 409 with its reason.
 */
export async function handleVerdicts(request: Request, store: VerdictStore, log: EventLog): Promise<Response> {
  const url = new URL(request.url);
  try {
    const id = decodeURIComponent(url.pathname.slice(VERDICTS_PATH.length));
    if (request.method === "GET" && id === "") {
      const work = url.searchParams.get("work");
      if (work && url.searchParams.has("pr"))
        return json(200, store.latest(work, url.searchParams.get("pr") ?? "") ?? null);
      if (work) return json(200, store.forWorkItem(work));
      if (url.searchParams.has("rebuild")) return json(200, store.rebuild(verdictEvents(log)));
      return json(400, { error: "name a work item or ask for rebuild" });
    }
    if (request.method === "GET")
      return json(200, (url.searchParams.has("superseded-by") ? store.supersededBy(id) : store.get(id)) ?? null);
    if (request.method === "POST" && id === "") {
      const body = (await request.json()) as { record: VerdictRecord; context: ValidationContext };
      return json(200, store.append(body.record, body.context));
    }
    return json(405, { error: "method not allowed" });
  } catch (error) {
    return json(409, { error: ourWords(error, INSIDE) });
  }
}
