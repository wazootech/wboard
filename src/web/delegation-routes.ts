import { Said } from "@/core/scm/transient.ts";
import { GitHubUnavailable, unavailable } from "@/presence/unavailable.ts";
import type { DelegationView } from "@/core/delegation/view.ts";
import type { RunRecord } from "@/core/run.ts";
import type { SettlementView } from "@/core/seal/types.ts";
import { INSIDE, ourWords } from "@/backend/our-words.ts";

/** Refused is a refusal that carries the HTTP status to answer with: 403 not allowed, 404 unknown, 409 not legal now. */
export class Refused extends Said {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 422,
    message: string,
  ) {
    super(message);
  }
}

/** DelegationRun is a run under a delegation; a write run also says where its evidence settlement stands (#313). */
export type DelegationRun = Pick<
  RunRecord,
  "id" | "state" | "harness" | "model" | "startedAt" | "endedAt" | "reason" | "cause"
> & { settlement?: SettlementView; unsettled?: string[] };

/** DelegationDetail is a delegation with the runs under it, which stay readable whatever its status. */
export interface DelegationDetail {
  delegation: DelegationView;
  runs: DelegationRun[];
}

/** DelegationActions is what the web view does with delegations, as the signed-in person. */
export interface DelegationActions {
  /** chain is a work item's delegations, oldest first, with both links. */
  chain(task: string): Promise<DelegationView[]>;
  one(id: string): Promise<DelegationDetail | undefined>;
  /** narrow reduces one effective term in place; a widening is refused with 409. */
  narrow(id: string, term: string, to: unknown): Promise<DelegationView>;
  /**
   * retract ends the delegation and stops its live runs. Only its delegator or an org owner may. `ended` counts the
   * runs it ended, and `unstopped` says why each run still live is.
   */
  retract(id: string, reason: string): Promise<DelegationView & { ended?: number; unstopped?: string[] }>;
}

const json = (status: number, body: unknown) => Response.json(body, { status });

async function mutate(request: Request, id: string, verb: string, actions: DelegationActions): Promise<Response> {
  const body = (await request.json().catch(() => null)) as {
    term?: unknown;
    to?: unknown;
    reason?: unknown;
  } | null;
  if (verb === "retract") {
    if (typeof body?.reason !== "string" || body.reason.trim() === "") return json(400, { error: "say why in reason" });
    return json(200, await actions.retract(id, body.reason));
  }
  if (typeof body?.term !== "string" || body.to === undefined) return json(400, { error: "send term and to" });
  return json(200, await actions.narrow(id, body.term, body.to));
}

/**
 * handleDelegationApi answers `/api/delegations?task=`, `/api/delegations/<id>`, and `POST` to `<id>/narrow` and
 * `<id>/retract`, or returns undefined for other paths. The POSTs need the page's CSRF token (`isAllowed`).
 */
export async function handleDelegationApi(
  request: Request,
  actions: DelegationActions | undefined,
  isAllowed: (request: Request) => boolean,
): Promise<Response | undefined> {
  const { pathname, searchParams } = new URL(request.url);
  if (pathname !== "/api/delegations" && !pathname.startsWith("/api/delegations/")) return undefined;
  if (!actions) return json(404, { error: "this board has no delegations" });
  const [id, verb, ...rest] = pathname.slice("/api/delegations".length).split("/").filter(Boolean);
  try {
    if (request.method === "GET" && !id) {
      const task = searchParams.get("task");
      return task ? json(200, await actions.chain(task.toLowerCase())) : json(400, { error: "name a work item" });
    }
    if (request.method === "GET" && id && !verb) {
      const detail = await actions.one(decodeURIComponent(id));
      return detail ? json(200, detail) : json(404, { error: "no such delegation" });
    }
    if (request.method !== "POST" || !id || rest.length > 0 || (verb !== "narrow" && verb !== "retract")) {
      return json(405, { error: "method not allowed" });
    }
    if (!isAllowed(request)) return json(403, { error: "refused: not from this page" });
    return await mutate(request, decodeURIComponent(id), verb, actions);
  } catch (error) {
    if (error instanceof Refused) return json(error.status, { error: error.message });
    if (error instanceof GitHubUnavailable) return unavailable(error);
    return json(502, { error: ourWords(error, INSIDE) });
  }
}
