import type { DurableObjectState, WebSocket as CfWebSocket } from "@cloudflare/workers-types";
import { githubIdentifier, type Identify, type Identity, type Verify } from "@/presence/auth.ts";
import type { PresenceRecord } from "@/presence/types.ts";
import { type HubHost, type HubSocket, PresenceHub, type SocketTag } from "@/worker/hub.ts";
import { CONNECTED_PATH, handleConnected, markConnected } from "@/worker/connected.ts";
import { CODES_PATH, CodeStore, handleCodes } from "@/worker/codes.ts";
import { ORG_HEADER } from "@/worker/route.ts";
import { rememberUser } from "@/worker/known-users.ts";
import { adoptMessages } from "@/worker/message-adopt.ts";
import type { Profile } from "@/core/profile.ts";
import {
  handleProfile,
  PROFILE_PATH,
  profileFor,
  profileHas,
  profileName,
  profileOfAccount,
  profileOfLogin,
} from "@/worker/profile.ts";
import { handleLeases, LEASES_PATH } from "@/worker/leases.ts";
import { MessageStore } from "@/worker/messages.ts";
import { handleMessagesApi, isMessagesApi } from "@/worker/messages-api.ts";
import { handleMessages, MESSAGES_PATH } from "@/worker/messages-route.ts";
import { AS_SESSION_PATH, handleSessionAccess } from "@/worker/session-access.ts";
import { SessionStore } from "@/worker/sessions.ts";
import { handleSessions, SESSIONS_PATH } from "@/worker/sessions-route.ts";
import { handleSpend, SPEND_PATH, SpendStore } from "@/worker/spend.ts";
import { handleVault, VAULT_PATH } from "@/worker/vault.ts";
import { BINDINGS_PATH, handleBindings } from "@/worker/bindings.ts";

const RECORDS = "records";

/** WebSocketPairClass is the Workers runtime's WebSocketPair, which the Bun types this repo checks with lack. */
type WebSocketPairClass = new () => { 0: CfWebSocket; 1: CfWebSocket };

function hubSocket(ws: CfWebSocket): HubSocket {
  return {
    send(text) {
      // A socket can close between listing and sending; the close event cleans it up.
      try {
        ws.send(text);
      } catch {}
    },
    close: (code, reason) => ws.close(code, reason),
    tag: () => (ws.deserializeAttachment() as SocketTag | null) ?? undefined,
    retag: (tag) => ws.serializeAttachment(tag),
  };
}

function stateHost(ctx: DurableObjectState, sessions: () => SessionStore, profileOf: HubHost["profileOf"]): HubHost {
  return {
    sockets: () => ctx.getWebSockets().map(hubSocket),
    accept(tag) {
      const Pair = (globalThis as unknown as { WebSocketPair: WebSocketPairClass }).WebSocketPair;
      const { 0: client, 1: server } = new Pair();
      ctx.acceptWebSocket(server);
      server.serializeAttachment(tag);
      const init = { status: 101, webSocket: client } as ResponseInit;
      return { socket: hubSocket(server), response: new Response(null, init) };
    },
    load: () => ctx.storage.kv.get<PresenceRecord[]>(RECORDS) ?? [],
    save: (records) => ctx.storage.kv.put(RECORDS, records),
    wakeAt: (time) => void (time === undefined ? ctx.storage.deleteAlarm() : ctx.storage.setAlarm(time)),
    ended: (task, by) => void sessions().endForTask(task, by),
    checkedIn: (login) => markConnected(ctx.storage.kv, login, Date.now()),
    profileOf,
  };
}

/**
 * PresenceObject is one org's presence server as a SQLite-backed Durable Object. Its WebSockets hibernate, so an idle
 * board costs nothing; records live in storage and lapsed leases are dropped by an alarm.
 */
export class PresenceObject {
  private org = "";
  private identifier?: Identify;
  private readonly hub: PresenceHub;
  private spendStore?: SpendStore;
  private codeStore?: CodeStore;
  private sessionStore?: SessionStore;
  private messageStore?: MessageStore;

  // Every verified token records its login's account ID, so a send can stamp lease holders and people by ID (#160), and
  // mints or refreshes the person's profile (#221).
  private readonly identify: Identify = async (token) => {
    const who = await (this.identifier ??= githubIdentifier(this.org))(token);
    if (who) {
      rememberUser(this.ctx.storage.kv, who);
      this.adopt(profileFor(this.ctx.storage.kv, who));
    }
    return who;
  };

  // A person's messages stored under their account ID, before profiles, are rewritten under their profile the first
  // time it verifies here (#222).
  private adopt(profile: Profile): void {
    const kv = this.ctx.storage.kv;
    const marker = `adopted:${profile.id}`;
    if (kv.get(marker)) return;
    adoptMessages(this.messages(), profile.id, profile.github.accountId);
    kv.put(marker, true);
  }

  private readonly verify: Verify = async (token) => (await this.identify(token))?.login;

  constructor(private readonly ctx: DurableObjectState) {
    const host = stateHost(
      ctx,
      () => this.sessions(),
      async (token) => {
        const who = token ? await this.identify(token) : undefined;
        return who && profileFor(this.ctx.storage.kv, who, Date.now, { refreshLogin: false }).id;
      },
    );
    this.hub = new PresenceHub(host, this.verify);
  }

  private sessions(): SessionStore {
    return (this.sessionStore ??= new SessionStore(this.ctx.storage.sql));
  }

  private messages(): MessageStore {
    return (this.messageStore ??= new MessageStore(this.ctx.storage.sql));
  }

  /** fetch serves a request the Worker routed here, which names the org in a header. */
  fetch(request: Request): Promise<Response> {
    this.org = request.headers.get(ORG_HEADER) ?? this.org;
    const path = new URL(request.url).pathname;
    if (path.startsWith(PROFILE_PATH)) return Promise.resolve(handleProfile(request, this.ctx.storage.kv));
    if (path.startsWith(VAULT_PATH)) return handleVault(request, this.ctx.storage.kv);
    if (path.startsWith(CONNECTED_PATH)) return Promise.resolve(handleConnected(request, this.ctx.storage.kv));
    if (path.startsWith(BINDINGS_PATH)) return handleBindings(request, this.ctx.storage.kv);
    if (path.startsWith(CODES_PATH)) {
      this.codeStore ??= new CodeStore(this.ctx.storage.sql);
      return Promise.resolve(handleCodes(request, this.codeStore));
    }
    if (path.startsWith(SESSIONS_PATH)) return handleSessions(request, this.sessions());
    if (path.startsWith(MESSAGES_PATH)) return handleMessages(request, this.messages());
    const registry = () => ({ held: this.hub.held(), live: this.sessions().live() });
    const store = () => this.messages();
    const kv = this.ctx.storage.kv;
    const profiles = {
      of: (who: Identity) => profileFor(kv, who, Date.now, { refreshLogin: false }).id,
      login: (login: string) => profileOfLogin(kv, login),
      account: (userId: number) => profileOfAccount(kv, userId),
      has: (id: string) => profileHas(kv, id),
      name: (id: string) => profileName(kv, id),
    };
    const api = (identify: Identify) => ({ identify, registry, store, profiles });
    const as =
      (who: Identity): Identify =>
      async () => {
        rememberUser(this.ctx.storage.kv, who);
        // The session's pilot is the login at its start, so it may be older than the stored one; only a verified token
        // refreshes the login.
        this.adopt(profileFor(this.ctx.storage.kv, who, Date.now, { refreshLogin: false }));
        return who;
      };
    if (path.startsWith(AS_SESSION_PATH)) {
      return handleSessionAccess(request, {
        session: (id) => this.sessions().get(id),
        messagesApi: (inner, who) => handleMessagesApi(inner, api(as(who))),
        presence: (inner, who) =>
          this.hub.fetchAs(inner, who.login, profileFor(kv, who, Date.now, { refreshLogin: false }).id),
      });
    }
    if (isMessagesApi(path)) return handleMessagesApi(request, api(this.identify));
    if (path.startsWith(LEASES_PATH)) return handleLeases(request, this.hub);
    if (path.startsWith(SPEND_PATH)) {
      this.spendStore ??= new SpendStore(this.ctx.storage.sql);
      return handleSpend(request, this.spendStore);
    }
    return this.hub.fetch(request);
  }

  /** webSocketMessage is called by the runtime for each message, waking the object if it hibernated. */
  webSocketMessage(ws: CfWebSocket, message: string | ArrayBuffer): void {
    this.hub.message(hubSocket(ws), typeof message === "string" ? message : new TextDecoder().decode(message));
  }

  /** webSocketClose is called by the runtime when a socket closes. */
  webSocketClose(ws: CfWebSocket): void {
    this.hub.close(hubSocket(ws));
  }

  /** alarm is called by the runtime when the next lease lapses. */
  alarm(): void {
    this.hub.alarm();
  }
}
