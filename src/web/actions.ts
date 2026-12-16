import type { Confirmation } from "@/backend/payer.ts";
import type { Payer } from "@/core/spend.ts";
import type { RunnerInfo } from "@/presence/runners.ts";

/** StartRequest is what the page sends to start a session. */
export interface StartRequest {
  runner: string;
  task: string;
  harness: string;
  /** payer is who pays for this one run, overriding saved defaults; sending it is how a person confirms a switch. */
  payer?: Payer;
}

/** MessageRequest is what the page sends to message a task's holders from its card. */
export interface MessageRequest {
  task: string;
  body: string;
}

/** HUMAN_KIND labels a message a person sent from a card, so the session that receives it can tell it from agent mail. */
export const HUMAN_KIND = "human";

/** Actions are what the web view can do beyond reading, when a presence server is configured. */
export interface Actions {
  /** token is a per-process secret the page must echo, so other sites and local programs cannot press Start. */
  token: string;
  runners(): Promise<RunnerInfo[]>;
  /** start answers a Confirmation, and starts nothing, when someone other than the expected payer would pay. */
  start(request: StartRequest): Promise<Confirmation | void>;
  /** message sends the signed-in person's message to the task, labeled human, as that person and never as a session. */
  message(request: MessageRequest): Promise<void>;
}

const json = (status: number, body: unknown) => Response.json(body, { status });

/** allowed checks that a POST came from this page: same Origin, JSON, and the per-process token. */
export function allowed(request: Request, token: string): boolean {
  const origin = request.headers.get("origin");
  const own = new URL(request.url).origin;
  const type = request.headers.get("content-type") ?? "";
  return origin === own && type.startsWith("application/json") && request.headers.get("x-wboard-token") === token;
}

/** sendMessage answers `/api/message`: a person's labeled message to a task, from its card. */
async function sendMessage(request: Request, actions: Actions): Promise<Response> {
  if (!allowed(request, actions.token)) return json(403, { error: "refused: not from this page" });
  const body = (await request.json().catch(() => null)) as Partial<MessageRequest> | null;
  if (!body || typeof body.task !== "string" || typeof body.body !== "string" || !body.body.trim()) {
    return json(400, { error: "send task and a message body" });
  }
  try {
    await actions.message({ task: body.task, body: body.body.trim() });
    return json(202, { ok: true });
  } catch (error) {
    return json(502, { error: error instanceof Error ? error.message : String(error) });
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
  if (path !== "/api/start") return undefined;
  if (request.method !== "POST") return json(405, { error: "method not allowed" });
  if (!actions) return json(404, { error: "no presence server configured" });
  if (!allowed(request, actions.token)) return json(403, { error: "refused: not from this page" });
  const body = (await request.json().catch(() => null)) as Partial<StartRequest> | null;
  if (!body || typeof body.runner !== "string" || typeof body.task !== "string" || typeof body.harness !== "string") {
    return json(400, { error: "send runner, task, and harness" });
  }
  const { runner, task, harness, payer } = body;
  if (payer !== undefined && payer !== "org" && payer !== "personal") return json(400, { error: "pick who pays" });
  try {
    const confirm = await actions.start({ runner, task, harness, ...(payer && { payer }) });
    return confirm ? json(409, { confirm }) : json(202, { ok: true });
  } catch (error) {
    return json(502, { error: error instanceof Error ? error.message : String(error) });
  }
}
