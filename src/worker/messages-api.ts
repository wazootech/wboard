import { type Address, HUMAN_KIND, isAddress, type MessageOwners } from "@/core/message.ts";
import { parseTaskId } from "@/core/task.ts";
import { bearer, type Identify } from "@/presence/auth.ts";
import { type Outgoing, SESSION_HEADER, type Waiting } from "@/presence/messages.ts";
import { type Caller, identifyCaller, liveSessions, reaches, type Registry } from "@/worker/mailbox.ts";
import { humanRefusal } from "@/worker/human-kind.ts";
import { answerDelegations, type DelegationsRead } from "@/worker/delegations-api.ts";
import { board, one } from "@/worker/message-board.ts";
import { fieldError, normalizeKind } from "@/worker/message-fields.ts";
import { labelled, type Profiles, stampOwners, type Viewer } from "@/worker/message-owners.ts";
import type { MessageStore } from "@/worker/messages.ts";

/**
 * MessagesApiDeps is what the public message API reads: the token check, which gives the caller's login and account
 * ID, registration, the message store, and the profiles known here, to key people and stamp a message's owners.
 */
export interface MessagesApiDeps {
  identify: Identify;
  registry: () => Registry;
  store: () => MessageStore;
  profiles: Profiles;
  /** delegations reads delegations for `GET /v1/delegations`; without it that route is a 404. */
  delegations?: DelegationsRead;
}

const ACK_PATH = /^\/v1\/messages\/([^/]+)\/ack$/;

const SHOW_PATH = /^\/v1\/messages\/([^/]+)$/;

const json = (status: number, body: unknown) => Response.json(body, { status });

/** decodePart decodes one path segment, or returns undefined for a malformed `%` escape. */
export function decodePart(part: string): string | undefined {
  try {
    return decodeURIComponent(part);
  } catch {
    return undefined;
  }
}

/** isMessagesApi says whether a path belongs to the public message API rather than the presence API. */
export const isMessagesApi = (path: string): boolean =>
  path === "/v1/sessions" || path === "/v1/delegations" || path.startsWith("/v1/messages");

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

/**
 * normalize lower-cases task addresses, and keys a person address on a profile ID: a login is looked up, and a profile ID
 * stays as it is. A bad task ID, a profile ID not minted here, or a login with no account on record here, is undefined.
 */
function normalize(to: Address, profiles: Profiles): Address | undefined {
  if (to.kind === "session") return { kind: to.kind, id: to.id };
  if (to.kind === "person") {
    const lower = to.id.toLowerCase();
    const id = lower.startsWith("prof_") ? lower : profiles.login(to.id);
    return id !== undefined && profiles.has(id) ? { kind: to.kind, id } : undefined;
  }
  const task = parseTaskId(to.id);
  return task && { kind: to.kind, id: task.id };
}

type Stamp = (to: Address) => MessageOwners;

/** Sender is who a send speaks for: the caller, whether its call sent SESSION_HEADER at all, and the registry. */
interface Sender {
  caller: Caller;
  named: boolean;
  registry: Registry;
}

async function send(
  request: Request,
  sender: Sender,
  store: MessageStore,
  stamp: Stamp,
  profiles: Profiles,
): Promise<Response> {
  const out: unknown = await request.json().catch(() => null);
  if (!isOutgoing(out)) return json(400, { error: "bad message" });
  const invalid = fieldError(out);
  if (invalid) return json(400, { error: invalid });
  const to = normalize(out.to, profiles);
  if (!to) return json(400, { error: "name a task as owner/repo#123, or a person who has signed in to this board" });
  // A retry returns what its key already sent, even if the send would be refused now, as after the holder left.
  const earlier = store.sent(sender.caller.from, out.idempotencyKey);
  if (earlier) return json(200, earlier);
  const kind = normalizeKind(out.kind);
  const refusal = kind === HUMAN_KIND ? humanRefusal({ ...sender, to }) : undefined;
  if (refusal) return json(refusal.status, { error: refusal.error });
  const { body, idempotencyKey, replyTo, thread, priority } = out;
  const draft = { from: sender.caller.from, to, kind, body, idempotencyKey, replyTo, thread, priority };
  const sent = store.send(draft, stamp(to));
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
function read(caller: Caller, store: MessageStore, name: Viewer["name"]): Response {
  const messages = store.inbox(caller.inbox).map((message) => {
    if (message.state !== "queued" && message.state !== "pushed") return labelled(message, name);
    return labelled(store.move(message.id, "seen", "read in the inbox")?.message ?? message, name);
  });
  return json(200, messages);
}

function ack(id: string, caller: Caller, store: MessageStore, profile: string): Response {
  const message = store.get(id);
  if (!message || !reaches(caller, message.to)) return json(404, { error: "no such message in your inbox" });
  const move = store.move(id, "acknowledged", "acknowledged by its recipient", { address: caller.from, profile });
  if (move?.kind === "illegal") return json(409, { error: `a ${message.state} message cannot be acknowledged` });
  return json(200, move?.message ?? message);
}

/**
 * handleMessagesApi answers the message API a session reaches with a GitHub token, under `/v1/`:
 *
 * - `GET sessions` lists the org's live sessions.
 * - `POST messages` sends as the caller: 201 for a new message, 200 when its idempotency key already sent one. The
 *   kind is trimmed, lower-cased, and plain ASCII; `human` is reserved for a person's message from a card (see
 *   humanRefusal). No header field may hold a newline or control character (see fieldError).
 * - `GET messages/waiting` counts the caller's open and unread messages without marking them seen.
 * - `POST messages/read` returns the open messages and marks them seen.
 * - `GET messages/board` pages through the org's messages as metadata, and `GET messages/<id>` shows one. The body
 *   comes only to an account stamped as an owner when the message was sent, and to a session only for its own mail;
 *   no org role grants it (see canReadBody).
 * - `POST messages/<id>/ack` acknowledges one of the caller's messages.
 *
 * The caller names its session in SESSION_HEADER; identifyCaller decides what that lets it send as and read.
 */
export async function handleMessagesApi(request: Request, deps: MessagesApiDeps): Promise<Response> {
  const token = bearer(request);
  const who = token ? await deps.identify(token) : undefined;
  if (!who) return json(401, { error: "send a GitHub token of an org member as Authorization: Bearer" });
  const url = new URL(request.url);
  const path = url.pathname;
  const registry = deps.registry();
  if (path === "/v1/sessions" && request.method === "GET") return json(200, liveSessions(registry));
  if (path === "/v1/delegations" && request.method === "GET" && deps.delegations) {
    return answerDelegations(url, deps.delegations);
  }
  const named = request.headers.has(SESSION_HEADER);
  const session = request.headers.get(SESSION_HEADER)?.trim() ?? "";
  const profile = deps.profiles.of(who);
  const caller = identifyCaller(who.login, profile, session, registry, deps.profiles.account);
  if (!caller) return json(403, { error: "that session belongs to someone else" });
  const store = deps.store();
  store.sweep();
  const viewer = { who, profile, caller, name: deps.profiles.name };
  const stamp = (to: Address) => stampOwners(profile, to, registry, deps.profiles);
  if (path === "/v1/messages" && request.method === "POST") {
    return send(request, { caller, named, registry }, store, stamp, deps.profiles);
  }
  if (path === "/v1/messages/waiting" && request.method === "GET") return json(200, waiting(caller, store));
  if (path === "/v1/messages/read" && request.method === "POST") return read(caller, store, viewer.name);
  if (path === "/v1/messages/board" && request.method === "GET") return board(url, viewer, store);
  const shown = SHOW_PATH.exec(path)?.[1] ?? ACK_PATH.exec(path)?.[1];
  const id = shown === undefined ? undefined : decodePart(shown);
  if (shown !== undefined && id === undefined) return json(400, { error: "the message ID in the path is malformed" });
  if (id && SHOW_PATH.test(path) && request.method === "GET") return one(id, viewer, store);
  if (id && ACK_PATH.test(path) && request.method === "POST") return ack(id, caller, store, profile);
  return json(404, { error: "not found" });
}
