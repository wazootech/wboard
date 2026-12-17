import type { MessageRecord } from "@/core/message.ts";
import { canReadBody, labelled, type Viewer } from "@/worker/message-owners.ts";
import type { Cursor, MessageStore } from "@/worker/messages.ts";

/**
 * MessageView is a message as the board shows it to someone: its metadata always, and its body only when canReadBody
 * allows. `bodyHidden` marks a message whose body was withheld. The idempotency key and the owner stamps never show.
 */
export type MessageView = Omit<MessageRecord, "body" | "idempotencyKey" | "owners"> & {
  body?: string;
  bodyHidden?: true;
};

/** BoardPage is one page of the board, newest first, and the token for the next page when there is one. */
export interface BoardPage {
  messages: MessageView[];
  nextPageToken?: string;
}

/** PAGE_SIZE is how many messages a board page holds when the caller names no `pageSize`. */
export const PAGE_SIZE = 50;

/** PAGE_MAX is the largest `pageSize` the board accepts. */
export const PAGE_MAX = 200;

const json = (status: number, body: unknown) => Response.json(body, { status });

/** viewMessage shows a message to a viewer: its metadata, and the body only when canReadBody allows. */
export function viewMessage(message: MessageRecord, viewer: Viewer): MessageView {
  const { body, idempotencyKey: _key, owners: _owners, ...metadata } = labelled(message, viewer.name);
  return canReadBody(message, viewer) ? { ...metadata, body } : { ...metadata, bodyHidden: true };
}

const tokenOf = (message: MessageRecord) => `${message.createdAt}:${message.id}`;

function cursorOf(token: string): Cursor | undefined {
  const match = /^([0-9]{1,16}):(msg_[\w-]{1,64})$/.exec(token);
  return match ? { createdAt: Number(match[1]), id: match[2] ?? "" } : undefined;
}

function sizeOf(text: string | null): number | undefined {
  if (text === null) return PAGE_SIZE;
  const size = /^[0-9]{1,3}$/.test(text) ? Number(text) : 0;
  return size >= 1 && size <= PAGE_MAX ? size : undefined;
}

/**
 * board answers `GET /v1/messages/board?pageSize=&pageToken=`: one page of the org's messages, newest first, as
 * metadata with the body only where the viewer may read it. It reads one page more than it shows, never every row.
 */
export function board(url: URL, viewer: Viewer, store: MessageStore): Response {
  const size = sizeOf(url.searchParams.get("pageSize"));
  if (size === undefined) return json(400, { error: `pageSize is a whole number from 1 to ${PAGE_MAX}` });
  const token = url.searchParams.get("pageToken");
  const after = token === null ? undefined : cursorOf(token);
  if (token !== null && !after) return json(400, { error: "pageToken is not one this board gave out" });
  const rows = store.page(size + 1, after);
  const shown = rows.slice(0, size);
  const last = shown.at(-1);
  const page: BoardPage = { messages: shown.map((message) => viewMessage(message, viewer)) };
  if (rows.length > size && last) page.nextPageToken = tokenOf(last);
  return json(200, page);
}

/** one answers `GET /v1/messages/<id>`: one message, shown the same way. */
export function one(id: string, viewer: Viewer, store: MessageStore): Response {
  const message = store.get(id);
  return message ? json(200, viewMessage(message, viewer)) : json(404, { error: "no such message" });
}
