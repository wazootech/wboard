import type { Address } from "@/core/message.ts";
import type { ProfileId } from "@/core/profile.ts";
import type { SessionRecord } from "@/core/session.ts";
import type { Identity } from "@/presence/auth.ts";
import { SESSION_HEADER } from "@/presence/messages.ts";
import type { PresenceRecord } from "@/presence/types.ts";
import type { Registry } from "@/worker/mailbox.ts";
import type { BoardPage, MessageView } from "@/worker/message-board.ts";
import { EventLog } from "@/worker/event-log.ts";
import { MessageEvents } from "@/worker/message-events.ts";
import { MessageStore } from "@/worker/messages.ts";
import { handleMessagesApi, type MessagesApiDeps } from "@/worker/messages-api.ts";
import { AS_SESSION_PATH, CLAIM_HEADER, handleSessionAccess } from "@/worker/session-access.ts";
import { memorySql } from "./memory-sql.ts";

/** profileOf is the fixture's profile ID for a login: `prof_` and the lower-cased login. */
export const profileOf = (login: string): ProfileId => `prof_${login.toLowerCase()}`;

/** loggedProfile is a profile ID of the shape the log requires, for an org built with a log: account `userId`'s. */
export const loggedProfile = (userId: number): ProfileId =>
  `prof_00000000-0000-4000-8000-${String(userId).padStart(12, "0")}`;

/** lease is a live lease of `login` on `task` under `session`. */
export const lease = (login: string, session: string, task: string): PresenceRecord => ({
  login,
  session,
  task,
  harness: "codex",
  activity: "coding",
  profile: profileOf(login),
  claimedAt: 0,
  seenAt: 0,
  expiresAt: 1e15,
});

/** cloud is a running cloud session piloted by `pilot` (account `userId`) on `task`. */
export const cloud = (id: string, pilot: string, userId: number, task: string): SessionRecord =>
  ({
    id,
    pilot,
    userId,
    task,
    harness: "claude",
    adapter: "managed-agents",
    state: "running",
  }) as SessionRecord;

/**
 * messageOrg is one org's message API on an in-memory store. Tokens name people: ada (1), Bob (2), cy (3), root (4,
 * an org owner), and mallory (5). ada leases acme/app#7 as s1; Bob pilots cloud sessions ws_2 on acme/app#8 and ws_3
 * on acme/app#9. `people` and `ids` can change, to rename someone; `registry` can change, to lapse or claim a lease.
 */
export function messageOrg(logged = false) {
  let n = 0;
  let clock = 1_000;
  const sql = memorySql();
  const log = new EventLog(
    sql,
    () => "acme",
    () => 1_000,
  );
  /** ended is runs that finished: the object still finds them by ID, though no live list holds them. */
  const ended: SessionRecord[] = [];
  const events = new MessageEvents(
    log,
    (id) => [...registry.live, ...ended].find((record) => record.id === id),
    loggedProfile,
  );
  const store = new MessageStore(
    sql,
    () => clock++,
    () => `msg_${++n}`,
    logged ? events : undefined,
  );
  const people = new Map<string, Identity>([
    ["t-ada", { login: "ada", userId: 1 }],
    ["t-bob", { login: "Bob", userId: 2 }],
    ["t-cy", { login: "cy", userId: 3 }],
    ["t-root", { login: "root", userId: 4 }],
    ["t-mallory", { login: "mallory", userId: 5 }],
  ]);
  const ids = new Map([...people.values()].map((who) => [who.login.toLowerCase(), who.userId]));
  const accountId = (who: Identity) => (logged ? loggedProfile(who.userId) : profileOf(who.login));
  const accounts = new Map<number, ProfileId>([...people.values()].map((who) => [who.userId, accountId(who)]));
  /** mint is the profile of an account: the one it had, or a new one for an account that has not been seen. */
  const mint = (who: Identity): ProfileId => {
    const id = accounts.get(who.userId) ?? `prof_${who.login.toLowerCase()}-${who.userId}`;
    accounts.set(who.userId, id);
    return id;
  };
  const registry: Registry = {
    held: [lease("ada", "s1", "acme/app#7")],
    live: [cloud("ws_2", "Bob", 2, "acme/app#8"), cloud("ws_3", "Bob", 2, "acme/app#9")],
  };
  const deps: MessagesApiDeps = {
    identify: async (token) => people.get(token),
    registry: () => registry,
    store: () => store,
    profiles: {
      of: mint,
      login: (login) => {
        const userId = ids.get(login.toLowerCase());
        return userId === undefined ? undefined : accounts.get(userId);
      },
      account: (userId) => accounts.get(userId),
      has: (id) => [...accounts.values()].includes(id as ProfileId),
      name: (id) => [...people.values()].find((who) => accounts.get(who.userId) === id)?.login,
    },
  };
  const call = (token: string, method: string, path: string, body?: unknown, session?: string) => {
    const headers: Record<string, string> = {
      authorization: `bearer ${token}`,
    };
    if (session) headers[SESSION_HEADER] = session;
    const init = {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    };
    return handleMessagesApi(new Request(`https://p.test/v1/messages${path}`, init), deps);
  };
  /** asToken calls the API as a cloud session's token would, through the Worker's session access. */
  const asToken = (session: string, method: string, path: string, body?: unknown) => {
    const record = registry.live.find((record) => record.id === session);
    const claim = {
      session,
      task: record?.task ?? "acme/app#8",
      login: record?.pilot ?? "Bob",
    };
    const request = new Request(`https://p.test${AS_SESSION_PATH}/v1/messages${path}`, {
      method,
      headers: { [CLAIM_HEADER]: JSON.stringify(claim) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return handleSessionAccess(request, {
      session: (id) => registry.live.find((record) => record.id === id),
      messagesApi: (inner, who) => handleMessagesApi(inner, { ...deps, identify: async () => who }),
      presence: async () => new Response(null, { status: 500 }),
    });
  };
  const send = async (token: string, to: Address, body: string, session?: string) => {
    const sent = await call(token, "POST", "", { to, kind: "note", body, idempotencyKey: `k${n + 1}` }, session);
    return ((await sent.json()) as { id: string }).id;
  };
  const page = async (response: Response | Promise<Response>) => (await (await response).json()) as BoardPage;
  /** bodies maps each message a caller sees on the board's first page to its body, or undefined when hidden. */
  const bodies = async (token: string, session?: string) => {
    const { messages } = await page(call(token, "GET", "/board", undefined, session));
    return Object.fromEntries(messages.map((message: MessageView) => [message.id, message.body]));
  };
  const tokenBodies = async (session: string) => {
    const { messages } = await page(asToken(session, "GET", "/board"));
    return Object.fromEntries(messages.map((message: MessageView) => [message.id, message.body]));
  };
  return {
    store,
    log,
    people,
    ids,
    registry,
    ended,
    call,
    asToken,
    send,
    page,
    bodies,
    tokenBodies,
  };
}
