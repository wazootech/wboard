import type { Address, MessageRecord, Priority } from "@/core/message.ts";
import type { Fetch } from "@/github/client.ts";
import { PresenceError } from "@/presence/client.ts";

/** SESSION_HEADER names the caller's own session on message calls. The server checks it against registration. */
export const SESSION_HEADER = "x-wboard-session";

/** BODY_MAX caps a message body, so a message stays a message and never carries a transcript. */
export const BODY_MAX = 4_000;

/** LiveSession is one live session as `wboard_sessions` lists it: a lease holder or a registered cloud session. */
export interface LiveSession {
  id: string;
  /** The GitHub login the session acts for. */
  login: string;
  harness: string;
  agent?: string;
  /** The task it holds or was started on, lower-case `owner/repo#123`. */
  task?: string;
  /** The adapter that runs a registered cloud session, such as `managed-agents`. */
  adapter?: string;
}

/** Outgoing is what a session asks to send. The server fills in the sender from the caller's registration. */
export interface Outgoing {
  to: Address;
  kind: string;
  body: string;
  idempotencyKey: string;
  replyTo?: string;
  thread?: string;
  priority?: Priority;
}

/** SendResult is a sent message, and whether this call created it or repeated an earlier send with the same key. */
export interface SendResult {
  created: boolean;
  message: MessageRecord;
}

/** MessageClient is one session's access to the org's messages, over the presence API with a GitHub token. */
export interface MessageClient {
  sessions(): Promise<LiveSession[]>;
  send(outgoing: Outgoing): Promise<SendResult>;
  /** inbox returns the caller's open messages and marks the undelivered ones seen. */
  inbox(): Promise<MessageRecord[]>;
  /** waiting counts the caller's open messages without marking any of them seen. */
  waiting(): Promise<number>;
  ack(id: string): Promise<MessageRecord>;
}

/** createMessageClient returns a message client for `session` on the presence server at `base`. */
export function createMessageClient(
  base: string,
  token: string,
  session: string,
  fetcher: Fetch = fetch,
): MessageClient {
  const headers = {
    authorization: `bearer ${token}`,
    "content-type": "application/json",
    "user-agent": "wboard",
    [SESSION_HEADER]: session,
  };
  const call = async <T>(method: string, path: string, body?: unknown): Promise<{ status: number; data: T }> => {
    const init = { method, headers, body: body === undefined ? undefined : JSON.stringify(body) };
    const response = await fetcher(`${base}${path}`, init);
    const data = (await response.json().catch(() => ({}))) as T & { error?: unknown };
    if (!response.ok) throw new PresenceError(`messages: HTTP ${response.status} ${String(data.error ?? "")}`.trim());
    return { status: response.status, data };
  };
  return {
    sessions: async () => (await call<LiveSession[]>("GET", "/v1/sessions")).data,
    async send(outgoing) {
      const { status, data } = await call<MessageRecord>("POST", "/v1/messages", outgoing);
      return { created: status === 201, message: data };
    },
    inbox: async () => (await call<MessageRecord[]>("POST", "/v1/messages/read")).data,
    waiting: async () => (await call<{ count: number }>("GET", "/v1/messages/waiting")).data.count,
    ack: async (id) => (await call<MessageRecord>("POST", `/v1/messages/${encodeURIComponent(id)}/ack`)).data,
  };
}
