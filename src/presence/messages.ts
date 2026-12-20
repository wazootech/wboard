import type { DelegationView } from "@/core/delegation/view.ts";
import type { RunKind } from "@/core/run.ts";
import type { Delivery } from "@/core/delivery.ts";
import type { Address, MessageRecord, Priority } from "@/core/message.ts";
import type { Fetch } from "@/core/fetch.ts";
import { PresenceError } from "@/presence/client.ts";

/** SESSION_HEADER names the caller's own session on message calls. The server checks it against registration. */
export const SESSION_HEADER = "x-wboard-session";

/** BODY_MAX caps a message body, so a message stays a message and never carries a transcript. */
export const BODY_MAX = 4_000;

/** LiveRun is one live session as `wboard_runs` lists it: a lease holder or a registered cloud session. */
export interface LiveRun {
  id: string;
  /** The GitHub login the session acts for. */
  login: string;
  harness: string;
  agent?: string;
  /** The task it holds or was started on, lower-case `owner/repo#123`. */
  task?: string;
  /** The adapter that runs a registered cloud session, such as `managed-agents`. */
  adapter?: string;
  /** Who holds a registered run; a lease holder with no run has none. */
  kind?: RunKind;
  /** How a message reaches the session, and so how soon. */
  delivery?: Delivery;
  /** The delegation the run is under, with its status and spend (#192); absent for a lease and for a legacy run. */
  delegation?: { id: string; status: string; spentCents: number; ceilingCents: number };
  /** Where the run's evidence settlement stands (#313): a state name only, never a path or a diff. */
  evidence?: string;
  /** True for a run from before delegations, shown as pre-delegation. */
  legacy?: true;
}

/** Waiting counts a caller's open messages, read or not, without marking any of them seen. */
export interface Waiting {
  /** Open messages: queued, pushed, or seen but not yet acknowledged. */
  count: number;
  /** Open messages the caller has not read yet: queued or pushed. */
  unseen: number;
  /** When the newest unread message was sent, in epoch ms, or 0. With `unseen`, it names one batch of news. */
  newest: number;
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
  /** runs lists the live runs from `/v1/runs`, or from `/v1/sessions` once if the server answers 404. */
  runs(): Promise<LiveRun[]>;
  send(outgoing: Outgoing): Promise<SendResult>;
  /** inbox returns the caller's open messages and marks the undelivered ones seen. */
  inbox(): Promise<MessageRecord[]>;
  /** delegations reads one delegation by ID, or a work item's chain, oldest first (#192). */
  delegations(query: { id?: string; task?: string }): Promise<DelegationView[]>;
  /** waiting counts the caller's open and unread messages without marking any of them seen. */
  waiting(): Promise<Waiting>;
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
    // A person's own client, as a card's, names no session and sends no header: the server refuses `human` with one.
    ...(session && { [SESSION_HEADER]: session }),
  };
  const call = async <T>(method: string, path: string, body?: unknown): Promise<{ status: number; data: T }> => {
    const init = { method, headers, body: body === undefined ? undefined : JSON.stringify(body) };
    const response = await fetcher(`${base}${path}`, init);
    const data = (await response.json().catch(() => ({}))) as T & { error?: unknown };
    if (!response.ok) {
      const message = `messages: HTTP ${response.status} ${String(data.error ?? "")}`.trim();
      throw new PresenceError(message, undefined, response.status);
    }
    return { status: response.status, data };
  };
  return {
    async runs() {
      try {
        return (await call<LiveRun[]>("GET", "/v1/runs")).data;
      } catch (error) {
        // TODO(#329): remove after one release
        if (!(error instanceof PresenceError && error.status === 404)) throw error;
        return (await call<LiveRun[]>("GET", "/v1/sessions")).data;
      }
    },
    async delegations({ id, task }) {
      const query = id ? `id=${encodeURIComponent(id)}` : `task=${encodeURIComponent(task ?? "")}`;
      return (await call<DelegationView[]>("GET", `/v1/delegations?${query}`)).data;
    },
    async send(outgoing) {
      const { status, data } = await call<MessageRecord>("POST", "/v1/messages", outgoing);
      return { created: status === 201, message: data };
    },
    inbox: async () => (await call<MessageRecord[]>("POST", "/v1/messages/read")).data,
    async waiting() {
      const { count = 0, unseen = 0, newest = 0 } = (await call<Partial<Waiting>>("GET", "/v1/messages/waiting")).data;
      return { count, unseen, newest };
    },
    ack: async (id) => (await call<MessageRecord>("POST", `/v1/messages/${encodeURIComponent(id)}/ack`)).data,
  };
}
