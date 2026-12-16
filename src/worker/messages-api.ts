import { type Address, isAddress } from "@/core/message.ts";
import { parseTaskId } from "@/core/task.ts";
import { authenticate } from "@/presence/router.ts";
import type { Verify } from "@/presence/auth.ts";
import { BODY_MAX, type Outgoing, SESSION_HEADER, type Waiting } from "@/presence/messages.ts";
import {
  type Caller,
  identifyCaller,
  liveSessions,
  ownedAddresses,
  reaches,
  type Registry,
  viewMessage,
} from "@/worker/mailbox.ts";
import type { MessageStore } from "@/worker/messages.ts";

/** MessagesApiDeps is what the public message API reads: the token check, registration, and the message store. */
export interface MessagesApiDeps {
  verify: Verify;
  registry: () => Registry;
  store: () => MessageStore;
}

const ACK_PATH = /^\/v1\/messages\/([^/]+)\/ack$/;

const SHOW_PATH = /^\/v1\/messages\/([^/]+)$/;

const json = (status: number, body: unknown) => Response.json(body, { status });

/** isMessagesApi says whether a path belongs to the public message API rather than the presence API. */
export const isMessagesApi = (path: string): boolean => path === "/v1/sessions" || path.startsWith("/v1/messages");

const optional = (value: unknown) => value === undefined || typeof value === "string";

const isOutgoing = (value: unknown): value is Outgoing => {
  const out = (value ?? {}) as Partial<Outgoing>;
  return (
    isAddress(out.to) &&
    typeof out.kind === "string" &&
    typeof out.body === "string" &&
    typeof out.idempotencyKey === "string" &&
    out.idempotencyKey !== "" &&
    optional(out.replyTo) &&
    optional(out.thread) &&
    (out.priority === undefined || out.priority === "normal" || out.priority === "urgent")
  );
};

/** normalize lower-cases task and person addresses, as leases and logins are compared. A bad task ID is undefined. */
function normalize(to: Address): Address | undefined {
  if (to.kind === "session") return to;
  if (to.kind === "person") return { kind: to.kind, id: to.id.toLowerCase() };
  const task = parseTaskId(to.id);
  return task && { kind: to.kind, id: task.id };
}

async function send(request: Request, caller: Caller, store: MessageStore): Promise<Response> {
  const out: unknown = await request.json().catch(() => null);
  if (!isOutgoing(out)) return json(400, { error: "bad message" });
  if (out.body.length > BODY_MAX) return json(400, { error: `a message body is at most ${BODY_MAX} characters` });
  const to = normalize(out.to);
  if (!to) return json(400, { error: "name a task as owner/repo#123" });
  const { kind, body, idempotencyKey, replyTo, thread, priority } = out;
  const draft = { from: caller.from, to, kind, body, idempotencyKey, replyTo, thread, priority };
  const sent = store.send(draft);
  return json(sent.created ? 201 : 200, sent.message);
}

/** waiting counts the caller's open and unread messages, and dates the newest unread one, marking nothing seen. */
function waiting(caller: Caller, store: MessageStore): Waiting {
  const open = store.inbox(caller.inbox);
  const unread = open.filter((message) => message.state === "queued" || message.state === "pushed");
  const newest = Math.max(0, ...unread.map((message) => message.createdAt));
  return { count: open.length, unseen: unread.length, newest };
}

/** read returns the caller's open messages and marks the undelivered ones seen, as reading them is. */
function read(caller: Caller, store: MessageStore): Response {
  const messages = store.inbox(caller.inbox).map((message) => {
    if (message.state !== "queued" && message.state !== "pushed") return message;
    return store.move(message.id, "seen", "read in the inbox")?.message ?? message;
  });
  return json(200, messages);
}

/** board lists every message in the org as metadata, with the body only on those the caller is a participant in. */
function board(login: string, caller: Caller, registry: Registry, store: MessageStore): Response {
  const owned = [...ownedAddresses(login, registry), ...caller.inbox];
  return json(
    200,
    store.all().map((message) => viewMessage(message, owned)),
  );
}

/** one shows a single message the same way: its metadata to anyone in the org, its body to a participant. */
function one(id: string, login: string, caller: Caller, registry: Registry, store: MessageStore): Response {
  const message = store.get(id);
  if (!message) return json(404, { error: "no such message" });
  return json(200, viewMessage(message, [...ownedAddresses(login, registry), ...caller.inbox]));
}

function ack(id: string, caller: Caller, store: MessageStore): Response {
  const message = store.get(id);
  if (!message || !reaches(caller, message.to)) return json(404, { error: "no such message in your inbox" });
  const move = store.move(id, "acknowledged", "acknowledged by its recipient");
  if (move?.kind === "illegal") return json(409, { error: `a ${message.state} message cannot be acknowledged` });
  return json(200, move?.message ?? message);
}

/**
 * handleMessagesApi answers the message API a session reaches with a GitHub token, under `/v1/`:
 *
 * - `GET sessions` lists the org's live sessions.
 * - `POST messages` sends as the caller: 201 for a new message, 200 when its idempotency key already sent one.
 * - `GET messages/waiting` counts the caller's open and unread messages without marking them seen.
 * - `POST messages/read` returns the open messages and marks them seen.
 * - `GET messages/board` lists every message in the org as metadata, and `GET messages/<id>` shows one. The body
 * comes only to a participant or an owning account; no org role grants it.
 * - `POST messages/<id>/ack` acknowledges one of the caller's messages.
 *
 * The caller names its session in SESSION_HEADER; identifyCaller decides what that lets it send as and read.
 */
export async function handleMessagesApi(request: Request, deps: MessagesApiDeps): Promise<Response> {
  const login = await authenticate(request, deps.verify);
  if (login instanceof Response) return login;
  const path = new URL(request.url).pathname;
  const registry = deps.registry();
  if (path === "/v1/sessions" && request.method === "GET") return json(200, liveSessions(registry));
  const caller = identifyCaller(login, request.headers.get(SESSION_HEADER) ?? "", registry);
  if (!caller) return json(403, { error: "that session belongs to someone else" });
  const store = deps.store();
  store.sweep();
  if (path === "/v1/messages" && request.method === "POST") return send(request, caller, store);
  if (path === "/v1/messages/waiting" && request.method === "GET") return json(200, waiting(caller, store));
  if (path === "/v1/messages/read" && request.method === "POST") return read(caller, store);
  if (path === "/v1/messages/board" && request.method === "GET") return board(login, caller, registry, store);
  const shown = SHOW_PATH.exec(path)?.[1];
  if (shown && request.method === "GET") return one(decodeURIComponent(shown), login, caller, registry, store);
  const id = ACK_PATH.exec(path)?.[1];
  if (id && request.method === "POST") return ack(decodeURIComponent(id), caller, store);
  return json(404, { error: "not found" });
}
