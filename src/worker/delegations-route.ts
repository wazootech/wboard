import { project } from "@/core/delegation/project.ts";
import { signingKey } from "@/core/delegation/sign.ts";
import type { Delegation, Narrowing, Parked } from "@/core/delegation/types.ts";
import type { ReadEvent } from "@/core/log/types.ts";
import { DelegationEvents } from "@/worker/delegation-events.ts";
import { DelegationStore } from "@/worker/delegations.ts";
import type { EventLog } from "@/worker/event-log.ts";
import type { SpendSql } from "@/worker/spend.ts";
import { INSIDE, ourWords } from "@/backend/our-words.ts";
import { Said } from "@/core/scm/transient.ts";

/** DELEGATIONS_PATH is where the Worker reads and writes an org's delegations. It is never routed from outside. */
export const DELEGATIONS_PATH = "/internal/delegations/";

/**
 * openDelegations makes an org's store, signing under the key derived from its SESSION_SECRET. With no secret the store
 * reads but refuses to draft, grant, or guard, since a key derived from nothing would be a public constant.
 */
export function openDelegations(sql: SpendSql, log: EventLog, secret = ""): DelegationStore {
  return new DelegationStore(sql, new DelegationEvents(log), secret === "" ? null : signingKey(secret));
}

/** sweepDelegations expires what is due. A refused append must not fail the alarm and retry forever; the next check expires it again. */
export function sweepDelegations(store: DelegationStore): void {
  try {
    store.sweep();
  } catch (error) {
    console.error("delegation sweep refused", error instanceof Error ? error.message : error);
  }
}

const json = (status: number, body: unknown) => Response.json(body, { status });

/** NotFound is a refusal that answers 404 rather than 409. */
class NotFound extends Said {}

/** Change is one body a PATCH carries: a narrowing, a park, or a retraction. `owner` says the actor is an org owner. */
interface Change {
  narrow?: Pick<Narrowing, "term" | "to" | "by"> & { clearsBinding?: boolean; owner?: boolean };
  park?: { by: string; binding: Parked["binding"]; decision?: Parked["decision"]; owner?: boolean };
  retract?: { by: string; reason: string; owner?: boolean };
}

/** delegationEvents reads the log page by page, keeping only delegation events, without their sensitive fields. */
function delegationEvents(log: EventLog): ReadEvent[] {
  const out: ReadEvent[] = [];
  let after = 0;
  for (let page = log.range(after, 1000); page.length; page = log.range(after, 1000)) {
    after = page.at(-1)?.seq ?? after;
    for (const event of page) if (event.subject.delegation_id) out.push({ ...event, sensitive: null });
  }
  return out;
}

function mayAct(d: Delegation, actor: { by: string; owner?: boolean }, what: string): void {
  if (actor.by !== d.delegator && !actor.owner) throw new Said(`only the delegator or an org owner ${what}`);
}

function change(store: DelegationStore, id: string, body: Change): Delegation {
  const d = store.get(id);
  if (!d) throw new NotFound("no such delegation");
  if (body.narrow) {
    mayAct(d, body.narrow, "narrows");
    return store.narrow(id, body.narrow, body.narrow.clearsBinding === true);
  }
  if (body.park) {
    mayAct(d, body.park, "parks");
    return store.park(id, body.park.binding, body.park.decision);
  }
  const { retract } = body;
  if (!retract) throw new Said("name a narrow, a park, or a retract");
  mayAct(d, retract, "retracts");
  return store.retract(id, retract.by, retract.reason);
}

/**
 * handleDelegations answers `/internal/delegations/`:
 *
 * - `GET ?task=<work item>` lists a work item's delegations, `GET <id>` reads one, and `GET ?rebuild` returns every
 *   delegation's state rebuilt from the event log alone.
 * - `POST` with `{ delegation, by, draft? }` stores a draft or grants (a repeat of one intent returns the first).
 * - `PATCH <id>` with a narrow, a park, or a retract; each names who acts, and only the delegator or an owner may.
 *
 * A refusal is a 409 with its reason, and an unknown delegation is a 404.
 */
export async function handleDelegations(request: Request, store: DelegationStore, log: EventLog): Promise<Response> {
  const url = new URL(request.url);
  try {
    const id = decodeURIComponent(url.pathname.slice(DELEGATIONS_PATH.length));
    if (request.method === "GET" && id === "") {
      const task = url.searchParams.get("task");
      if (task) return json(200, store.forTask(task));
      if (url.searchParams.has("rebuild")) return json(200, project(delegationEvents(log)));
      return json(400, { error: "name a work item or ask for rebuild" });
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
    const status = error instanceof NotFound ? 404 : 409;
    return json(status, { error: ourWords(error, INSIDE) });
  }
}
