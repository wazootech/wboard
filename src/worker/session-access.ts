import { isFinal } from "@/core/lifecycle.ts";
import type { SessionRecord } from "@/core/session.ts";
import type { Identity } from "@/presence/auth.ts";
import { SESSION_HEADER } from "@/presence/messages.ts";
import { isMessagesApi } from "@/worker/messages-api.ts";
import type { SessionClaim } from "@/worker/session-token.ts";

/**
 * AS_SESSION_PATH is where the Worker sends a request it accepted a session token for, as that session. Like every
 * `/internal/` path, it is never routed from outside, so the claim header below can only come from the Worker.
 */
export const AS_SESSION_PATH = "/internal/as-session";

/** CLAIM_HEADER carries the opened token's claim, as JSON, from the Worker to the org's PresenceObject. */
export const CLAIM_HEADER = "x-wboard-session-claim";

/** Vouched is the part of a session token's claim the PresenceObject checks against its registry. */
export type Vouched = Pick<SessionClaim, "session" | "task" | "login">;

/** SessionAccessDeps is what serving a session's request needs: its registry record, and the APIs it may reach. */
export interface SessionAccessDeps {
  session: (id: string) => SessionRecord | undefined;
  /** messagesApi answers the public message API as the verified account `who`: the session's pilot. */
  messagesApi: (request: Request, who: Identity) => Promise<Response>;
  /** presence answers the presence API as the verified account `who`: the session's pilot. */
  presence: (request: Request, who: Identity) => Promise<Response>;
  /** delegationStatus reads a run's delegation status, so a retracted one refuses the token on its next use (#269). */
  delegationStatus?: (id: string) => string | undefined;
}

/** ownDelegation says whether a `/v1/delegations` query names only the session's own delegation or its own task. */
function ownDelegation(url: URL, record: SessionRecord): boolean {
  const id = url.searchParams.get("id");
  const task = url.searchParams.get("task");
  if (id) return id === record.delegation;
  return task !== null && same(task, record.task) && record.delegation !== undefined;
}

const TASK_PATH = /^\/v1\/presence\/([^/]+)\/([^/]+)\/([0-9]+)$/;
// Both inner APIs read a bearer token; the Worker already verified the real one and never passes it on.
const PLACEHOLDER = "Bearer session-token";

const error = (status: number, message: string) => Response.json({ error: message }, { status });
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

function vouched(request: Request): Vouched | undefined {
  try {
    const claim = JSON.parse(request.headers.get(CLAIM_HEADER) ?? "") as Partial<Vouched>;
    const { session, task, login } = claim;
    return typeof session === "string" && typeof task === "string" && typeof login === "string"
      ? { session, task, login }
      : undefined;
  } catch {
    return undefined;
  }
}

/** liveRecord returns the session a claim names while it is live and still matches the claim, or undefined. */
export function liveRecord(claim: Vouched, find: SessionAccessDeps["session"]): SessionRecord | undefined {
  const record = find(claim.session);
  if (!record || isFinal(record.state)) return undefined;
  return same(record.pilot, claim.login) && same(record.task, claim.task) ? record : undefined;
}

function inner(request: Request, path: string, body?: string): Request {
  const url = new URL(request.url);
  const headers = { authorization: PLACEHOLDER, "content-type": "application/json" };
  return new Request(`${url.origin}${path}${url.search}`, { method: request.method, headers, body });
}

// A session's claim or update always names itself and keeps the link to watch it, whatever the body says.
async function putOwnTask(request: Request, path: string, record: SessionRecord, deps: SessionAccessDeps) {
  const match = TASK_PATH.exec(path);
  const task = match && `${decodeURIComponent(match[1] ?? "")}/${decodeURIComponent(match[2] ?? "")}#${match[3]}`;
  if (!task || !same(task, record.task))
    return error(403, `a session token may claim only its own task, ${record.task}`);
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (typeof body !== "object" || body === null) return error(400, "body must be a JSON object");
  const fixed = { ...body, session: record.id, machine: "cloud", ...(record.url && { url: record.url }) };
  return deps.presence(inner(request, path, JSON.stringify(fixed)), { login: record.pilot, userId: record.userId });
}

/**
 * handleSessionAccess serves `/internal/as-session/...` for a session token the Worker opened. On every request it
 * checks the registry: the session must exist, be live, and still have the claim's pilot and task. Then it allows only
 * `check`, the message API as `session:<id>`, and a claim or update (PUT) of the session's own task.
 */
export async function handleSessionAccess(request: Request, deps: SessionAccessDeps): Promise<Response> {
  const claim = vouched(request);
  const record = claim && liveRecord(claim, deps.session);
  if (!record) return error(401, "this session has ended or the token does not match it");
  if (record.delegation && deps.delegationStatus?.(record.delegation) === "retracted") {
    return error(401, "the delegation behind this session was retracted");
  }
  const url = new URL(request.url);
  const path = url.pathname.slice(AS_SESSION_PATH.length);
  if (path === "/v1/delegations" && !ownDelegation(url, record)) {
    return error(403, "a session token reads only its own delegation");
  }
  if (path === "/check") return new Response(null, { status: 204 });
  if (isMessagesApi(path)) {
    const body = request.method === "GET" || request.method === "HEAD" ? undefined : await request.text();
    const forwarded = inner(request, path, body);
    forwarded.headers.set(SESSION_HEADER, record.id);
    const answer = await deps.messagesApi(forwarded, { login: record.pilot, userId: record.userId });
    // A task's chain holds delegations other people granted too; a session token sees only its own.
    if (path !== "/v1/delegations" || !answer.ok) return answer;
    const chain = (await answer.json()) as { id: string }[];
    return Response.json(chain.filter((d) => d.id === record.delegation));
  }
  if (request.method === "PUT" && TASK_PATH.test(path)) return putOwnTask(request, path, record, deps);
  return error(403, "a session token reaches only the message API and its own task");
}
