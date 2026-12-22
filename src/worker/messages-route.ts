import { type Address, isAddress, isMessageState, type MessageDraft, parseAddress } from "@/core/message.ts";
import type { Registry } from "@/worker/mailbox.ts";
import { withRepos } from "@/worker/message-reach.ts";
import type { MessageStore } from "@/worker/messages.ts";

/** MESSAGES_PATH is where the Worker sends and reads an org's messages. It is never routed from outside. */
export const MESSAGES_PATH = "/internal/messages/";

/** MessageMove is the body of a PATCH: the state to move to, and why. */
export interface MessageMove {
  state: string;
  reason?: string;
}

const json = (status: number, body: unknown) => Response.json(body, { status });

const optional = (value: unknown, type: "string" | "number") => value === undefined || typeof value === type;

const isDraft = (value: unknown): value is MessageDraft => {
  const draft = (value ?? {}) as Partial<MessageDraft>;
  return (
    isAddress(draft.from) &&
    isAddress(draft.to) &&
    typeof draft.kind === "string" &&
    typeof draft.body === "string" &&
    draft.body.isWellFormed() &&
    typeof draft.idempotencyKey === "string" &&
    draft.idempotencyKey !== "" &&
    optional(draft.replyTo, "string") &&
    optional(draft.thread, "string") &&
    optional(draft.expiresAt, "number") &&
    (draft.priority === undefined || draft.priority === "normal" || draft.priority === "urgent")
  );
};

/**
 * handleMessages answers `/internal/messages/`. Every request first expires undelivered messages past their expiry.
 *
 * - `GET ?to=<kind>:<id>` lists the open messages to one or more addresses (repeat `to`), and with `&all` every one.
 * - `GET <id>` reads one message.
 * - `POST` sends a MessageDraft: 201 with a new message, or 200 with the one its idempotency key already sent.
 * - `PATCH <id>` moves a message to `{ state, reason? }`: 200 when moved or already there, 409 when not allowed.
 */
export async function handleMessages(
  request: Request,
  store: MessageStore,
  registry?: () => Registry,
): Promise<Response> {
  store.sweep();
  const url = new URL(request.url);
  const id = decodeURIComponent(url.pathname.slice(MESSAGES_PATH.length));
  if (request.method === "GET" && id === "") {
    const to = url.searchParams.getAll("to").map(parseAddress);
    if (to.length === 0 || to.includes(undefined)) return json(400, { error: "name each recipient as to=<kind>:<id>" });
    const asked = registry ? withRepos(to as Address[], registry()) : (to as Address[]);
    return json(200, store.inbox(asked, url.searchParams.has("all")));
  }
  if (request.method === "GET") {
    const message = store.get(id);
    return message ? json(200, message) : json(404, { error: "no such message" });
  }
  if (request.method === "POST" && id === "") {
    const draft: unknown = await request.json().catch(() => null);
    if (!isDraft(draft)) return json(400, { error: "bad message" });
    const sent = store.send(draft);
    return json(sent.created ? 201 : 200, sent.message);
  }
  if (request.method === "PATCH" && id !== "") {
    const change = ((await request.json().catch(() => null)) ?? {}) as Partial<MessageMove>;
    if (!isMessageState(change.state)) return json(400, { error: "name a delivery state" });
    const move = store.move(id, change.state, typeof change.reason === "string" ? change.reason : undefined);
    if (!move) return json(404, { error: "no such message" });
    if (move.kind !== "illegal") return json(200, move.message);
    return json(409, { error: `a ${move.message.state} message cannot become ${change.state}`, message: move.message });
  }
  return json(405, { error: "method not allowed" });
}
