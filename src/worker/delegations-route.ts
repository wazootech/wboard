import { project } from "@/core/delegation/project.ts";
import { signingKey } from "@/core/delegation/sign.ts";
import type { Delegation, Narrowing } from "@/core/delegation/types.ts";
import type { LogEvent } from "@/core/log/types.ts";
import { DelegationEvents } from "@/worker/delegation-events.ts";
import { DelegationStore } from "@/worker/delegations.ts";
import type { EventLog } from "@/worker/event-log.ts";
import type { SpendSql } from "@/worker/spend.ts";

type Parked = NonNullable<Delegation["parked"]>;

/** DELEGATIONS_PATH is where the Worker reads and writes an org's delegations. It is never routed from outside. */
export const DELEGATIONS_PATH = "/internal/delegations/";

/** openDelegations makes an org's store, signing under the key derived from its SESSION_SECRET. */
export function openDelegations(sql: SpendSql, log: EventLog, secret = ""): DelegationStore {
  return new DelegationStore(sql, new DelegationEvents(log), signingKey(secret));
}

const json = (status: number, body: unknown) => Response.json(body, { status });

/** Change is one body a PATCH carries: a narrowing, a park, or a retraction. `owner` says the actor is an org owner. */
interface Change {
  narrow?: Pick<Narrowing, "term" | "to" | "by">;
  park?: { binding: Parked["binding"]; decision?: Parked["decision"] };
  retract?: { by: string; reason: string; owner?: boolean };
}

function allEvents(log: EventLog): LogEvent[] {
  const out: LogEvent[] = [];
  for (let page = log.range(0, 1000); page.length; page = log.range(out.at(-1)?.seq ?? 0, 1000)) out.push(...page);
  return out;
}

function change(store: DelegationStore, id: string, body: Change): Delegation {
  if (body.narrow) return store.narrow(id, body.narrow);
  if (body.park) return store.park(id, body.park.binding, body.park.decision);
  const { retract } = body;
  if (!retract) throw new Error("name a narrow, a park, or a retract");
  const d = store.get(id);
  if (d && retract.by !== d.delegator && !retract.owner) throw new Error("only the delegator or an org owner retracts");
  return store.retract(id, retract.by, retract.reason);
}

/**
 * handleDelegations answers `/internal/delegations/`:
 *
 * - `GET ?task=<work item>` lists a work item's delegations, `GET <id>` reads one, and `GET ?rebuild` returns every
 *   delegation's state rebuilt from the event log alone.
 * - `POST` with `{ delegation, by, draft? }` stores a draft or grants (a repeat of one intent returns the first).
 * - `PATCH <id>` with a narrow, a park, or a retract.
 *
 * A refusal is a 409 with its reason.
 */
export async function handleDelegations(request: Request, store: DelegationStore, log: EventLog): Promise<Response> {
  const url = new URL(request.url);
  const id = decodeURIComponent(url.pathname.slice(DELEGATIONS_PATH.length));
  try {
    if (request.method === "GET" && id === "") {
      const task = url.searchParams.get("task");
      if (task) return json(200, store.forTask(task));
      if (url.searchParams.has("rebuild")) return json(200, project(allEvents(log)));
      return json(400, { error: "name a task or ask for rebuild" });
    }
    if (request.method === "GET") {
      const d = store.get(id);
      return d ? json(200, d) : json(404, { error: "no such delegation" });
    }
    if (request.method === "POST" && id === "") {
      const body = (await request.json()) as { delegation: Delegation; by: string; draft?: boolean };
      return json(200, body.draft ? store.draft(body.delegation) : store.grant(body.delegation, body.by));
    }
    if (request.method === "PATCH" && id !== "") return json(200, change(store, id, (await request.json()) as Change));
    return json(405, { error: "method not allowed" });
  } catch (error) {
    return json(409, { error: error instanceof Error ? error.message : String(error) });
  }
}
