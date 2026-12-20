import type { Confirmation } from "@/backend/payer.ts";
import type { StartTermsView } from "@/core/delegation/start-terms.ts";
import { type DelegationActions, handleDelegationApi } from "@/web/delegation-routes.ts";
import { handleRunApi, type RunActions } from "@/web/run-routes.ts";
import type { Payer } from "@/core/spend.ts";
import { parseTaskId } from "@/core/task.ts";
import { WORKER_NAME } from "@/factory/limits.ts";
import { PresenceError } from "@/presence/client.ts";
import { BODY_MAX } from "@/presence/messages.ts";
import type { RunnerInfo } from "@/presence/runners.ts";

/** StartRequest is what the page sends to start a session. */
export interface StartRequest {
  runner: string;
  task: string;
  harness: string;
  /** payer is who pays for this one run, overriding saved defaults; sending it is how a person confirms a switch. */
  payer?: Payer;
  /** termsHash is the hash of the terms the page showed before the click; a cloud Start grants only terms that still hash the same (#266). */
  termsHash?: string;
  /** supersedes is the open delegation a Start with new terms replaces. */
  supersedes?: string;
  /** role is the factory worker to start as, by directory name; only a host Start takes one, and its model wins. */
  role?: string;
}

/** TermsRequest is what the page asks to see before a Start. */
export type TermsRequest = Pick<StartRequest, "runner" | "task" | "harness" | "payer" | "supersedes" | "role">;

/** TermsReply is the terms a Start would grant, their hash, and the computed labels, or what to fix first. */
export interface TermsReply extends Partial<StartTermsView> {
  /** switched is why someone other than the wanted payer would pay; the page asks the person before it starts. */
  switched?: string;
  /** fix says why Start cannot proceed, in words the person can act on. */
  fix?: string;
  /** changed names the terms the open delegation cannot take, with `reason`; the page offers to start with new terms. */
  changed?: string[];
  reason?: string;
}

/** ChangedTerms is a Start's refusal when the terms changed since they were shown; nothing started. */
export interface ChangedTerms extends StartTermsView {
  /** changed names the terms that no longer hold. */
  changed: string[];
  /** reason says why the terms were refused, when a retry would widen the open delegation. */
  reason?: string;
}

/** MessageRequest is what the page sends to message a task's holders from its card. */
export interface MessageRequest {
  task: string;
  body: string;
  /** key is the draft's idempotency key, which the page keeps until the draft changes, so a retry sends once. */
  key: string;
}

/** Actions are what the web view can do beyond reading, when a presence server is configured. */
export interface Actions {
  /** token is a per-process secret the page must echo, so other sites and local programs cannot press Start. */
  token: string;
  runners(): Promise<RunnerInfo[]>;
  /** start answers a Confirmation, and starts nothing, when someone other than the expected payer would pay. */
  start(request: StartRequest): Promise<Confirmation | ChangedTerms | void>;
  /** terms shows the terms a cloud Start would grant. Only a hosted board has them; a cloud Start there needs their hash. */
  terms?(request: TermsRequest): Promise<TermsReply>;
  /** roles lists the factory roles a Start on this task can take; only a hosted board with a factory has any. */
  roles?(task: string): Promise<string[]>;
  /** message sends the signed-in person's message to the task, labeled human, as that person and never as a session. */
  message(request: MessageRequest): Promise<void>;
  /** delegations reads and changes a hosted board's delegations (#192). */
  delegations?: DelegationActions;
  /** runs asks for a failed run's evidence to be recaptured (#313). */
  runs?: RunActions;
}

const json = (status: number, body: unknown) => Response.json(body, { status });

/** allowed checks that a POST came from this page: same Origin, JSON, and the per-process token. */
export function allowed(request: Request, token: string): boolean {
  const origin = request.headers.get("origin");
  const own = new URL(request.url).origin;
  const type = request.headers.get("content-type") ?? "";
  return origin === own && type.startsWith("application/json") && request.headers.get("x-wboard-token") === token;
}

/** parseMessage reads a card's message request, or says what is wrong with it. */
function parseMessage(body: Partial<MessageRequest> | null): MessageRequest | string {
  const { task, key } = body ?? {};
  const text = typeof body?.body === "string" ? body.body.trim() : "";
  if (typeof task !== "string" || typeof key !== "string" || !key || !text) return "send task, key, and a message body";
  if (text.length > BODY_MAX) return `a message is at most ${BODY_MAX} characters`;
  if (!parseTaskId(task)) return "name a task as owner/repo#123";
  return { task, body: text, key };
}

/** upstreamStatus passes the message server's refusals on as 4xx (403 for its 401) and anything else as 502. */
function upstreamStatus(error: unknown): number {
  const status = error instanceof PresenceError ? (error.status ?? 0) : 0;
  if (status === 401) return 403;
  return status >= 400 && status < 500 ? status : 502;
}

/** sendMessage answers `/api/message`: a person's labeled message to a task, from its card. */
async function sendMessage(request: Request, actions: Actions): Promise<Response> {
  if (!allowed(request, actions.token)) return json(403, { error: "refused: not from this page" });
  const body = (await request.json().catch(() => null)) as Partial<MessageRequest> | null;
  const message = parseMessage(body);
  if (typeof message === "string") return json(400, { error: message });
  try {
    await actions.message(message);
    return json(202, { ok: true });
  } catch (error) {
    return json(upstreamStatus(error), { error: error instanceof Error ? error.message : String(error) });
  }
}

/** handleAction answers `/api/runners`, `/api/start`, and `/api/message`, or returns undefined for other paths. */
export async function handleAction(request: Request, actions: Actions | undefined): Promise<Response | undefined> {
  const path = new URL(request.url).pathname;
  if (path === "/api/runners" && request.method === "GET") return Response.json(actions ? await actions.runners() : []);
  if (path === "/api/message") {
    if (request.method !== "POST") return json(405, { error: "method not allowed" });
    return actions ? sendMessage(request, actions) : json(404, { error: "no presence server configured" });
  }
  if (path === "/api/start-terms") return showTerms(request, actions);
  if (path === "/api/roles" && request.method === "GET") {
    const task = new URL(request.url).searchParams.get("task") ?? "";
    return Response.json(actions?.roles && parseTaskId(task) ? await actions.roles(task).catch(() => []) : []);
  }
  const runApi = await handleRunApi(request, actions?.runs, (r) => allowed(r, actions?.token ?? ""));
  if (runApi) return runApi;
  const delegation = await handleDelegationApi(request, actions?.delegations, (r) => allowed(r, actions?.token ?? ""));
  if (delegation) return delegation;
  if (path !== "/api/start") return undefined;
  if (request.method !== "POST") return json(405, { error: "method not allowed" });
  if (!actions) return json(404, { error: "no presence server configured" });
  if (!allowed(request, actions.token)) return json(403, { error: "refused: not from this page" });
  const body = (await request.json().catch(() => null)) as Partial<StartRequest> | null;
  if (!body || typeof body.runner !== "string" || typeof body.task !== "string" || typeof body.harness !== "string") {
    return json(400, { error: "send runner, task, and harness" });
  }
  const { runner, task, harness, payer, termsHash, supersedes, role } = body;
  if (payer !== undefined && payer !== "org" && payer !== "personal") return json(400, { error: "pick who pays" });
  if (role !== undefined && role !== null && !(typeof role === "string" && WORKER_NAME.test(role)))
    return json(400, { error: "name a role as a worker directory name" });
  if (actions.terms && runner === "cloud" && typeof termsHash !== "string")
    return json(400, { error: "send the termsHash from /api/start-terms" });
  const extra = {
    ...(payer && { payer }),
    ...(typeof termsHash === "string" && { termsHash }),
    ...(typeof supersedes === "string" && { supersedes }),
    ...(typeof role === "string" && { role }),
  };
  try {
    const result = await actions.start({ runner, task, harness, ...extra });
    if (!result) return json(202, { ok: true });
    return "changed" in result ? json(409, result) : json(409, { confirm: result });
  } catch (error) {
    return json(502, { error: error instanceof Error ? error.message : String(error) });
  }
}

/** showTerms answers `GET /api/start-terms`: the terms a Start would grant, before the click. */
async function showTerms(request: Request, actions: Actions | undefined): Promise<Response> {
  if (request.method !== "GET") return json(405, { error: "method not allowed" });
  if (!actions?.terms) return json(404, { error: "this board shows no terms" });
  const query = new URL(request.url).searchParams;
  const keys = ["runner", "task", "harness", "payer", "supersedes", "role"];
  const [runner, task, harness, payer, supersedes, role] = keys.map((key) => query.get(key) ?? undefined);
  if (!runner || !task || !harness) return json(400, { error: "send runner, task, and harness" });
  if (payer !== undefined && payer !== "org" && payer !== "personal") return json(400, { error: "pick who pays" });
  if (role && !WORKER_NAME.test(role)) return json(400, { error: "name a role as a worker directory name" });
  try {
    const extra = { ...(supersedes && { supersedes }), ...(role && { role }) };
    const paying = payer === "org" || payer === "personal" ? payer : undefined;
    return json(200, await actions.terms({ runner, task, harness, ...extra, ...(paying && { payer: paying }) }));
  } catch (error) {
    return json(502, { error: error instanceof Error ? error.message : String(error) });
  }
}
