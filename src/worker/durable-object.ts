import type { DurableObjectState, WebSocket as CfWebSocket } from "@cloudflare/workers-types";
import { githubIdentifier, type Identify, type Verify } from "@/presence/auth.ts";
import { type HubHost, PresenceHub } from "@/worker/hub.ts";
import { answerPingsAsleep, hubSocket, stateHost } from "@/worker/presence-host.ts";
import { CONNECTED_PATH, handleConnected } from "@/worker/connected.ts";
import { CODES_PATH, CodeStore, handleCodes } from "@/worker/codes.ts";
import { ORG_HEADER } from "@/worker/route.ts";
import { rememberUser } from "@/worker/known-users.ts";
import { adoptOnce } from "@/worker/message-adopt.ts";
import { handleProfile, PROFILE_PATH, profileFor } from "@/worker/profile.ts";
import { exportDeps } from "@/worker/export-deps.ts";
import { handleExport, isExportApi } from "@/worker/export-route.ts";
import { kvProfiles } from "@/worker/profiles.ts";
import { handleLeases, LEASES_PATH } from "@/worker/leases.ts";
import { MessageEvents } from "@/worker/message-events.ts";
import { MessageStore } from "@/worker/messages.ts";
import { handleMessagesApi, isMessagesApi } from "@/worker/messages-api.ts";
import { handleMessages, MESSAGES_PATH } from "@/worker/messages-route.ts";
import { AS_SESSION_PATH, handleSessionAccess } from "@/worker/session-access.ts";
import { RunEvents } from "@/worker/run-events.ts";
import { SessionStore } from "@/worker/sessions.ts";
import { handleSessions as sessions, SESSIONS_PATH } from "@/worker/sessions-route.ts";
import { handleSpend, SPEND_PATH, SpendStore } from "@/worker/spend.ts";
import { durableLogSql, EventLog } from "@/worker/event-log.ts";
import { EVENTS_PATH, handleEvents } from "@/worker/events-route.ts";
import { handleVault, VAULT_PATH } from "@/worker/vault.ts";
import { BINDINGS_PATH, handleBindings } from "@/worker/bindings.ts";
import { actingAs } from "@/worker/acting-as.ts";
import { handleStartGrant, START_GRANT_PATH } from "@/worker/start-grant.ts";
import { openSessions } from "@/worker/delegation-guard.ts";
import type { DelegationStore } from "@/worker/delegations.ts";
import { DELEGATIONS_PATH, handleDelegations, openDelegations, sweepDelegations } from "@/worker/delegations-route.ts";
import { delegationsRead } from "@/worker/delegations-api.ts";
import { HostRuns } from "@/worker/host-runs.ts";
import { handleHostRuns, HOST_RUNS_PATH, hostText } from "@/worker/host-runs-route.ts";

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
  private eventLog?: EventLog;
  private runEvents?: RunEvents;
  private hostRunStore?: HostRuns;
  private delegationStore?: DelegationStore;

  // Every verified token records its login's account ID, so a send can stamp lease holders and people by ID (#160), and
  // mints or refreshes the person's profile (#221).
  private readonly identify: Identify = async (token) => {
    const who = await (this.identifier ??= githubIdentifier(this.org))(token);
    if (who) {
      rememberUser(this.ctx.storage.kv, who);
      adoptOnce(this.ctx.storage.kv, this.messages(), profileFor(this.ctx.storage.kv, who));
    }
    return who;
  };

  // The profile of the account behind a token the hub verified, to stamp the leases it claims.
  private readonly profileOf: HubHost["profileOf"] = async (token) => {
    const who = token ? await this.identify(token) : undefined;
    return who && profileFor(this.ctx.storage.kv, who, Date.now, { refreshLogin: false }).id;
  };

  private readonly verify: Verify = async (token) => (await this.identify(token))?.login;

  constructor(
    private readonly ctx: DurableObjectState,
    private readonly env: { SESSION_SECRET?: string } = {},
  ) {
    const host = stateHost(ctx, () => this.sessions(), this.profileOf);
    this.hub = new PresenceHub(host, this.verify);
    answerPingsAsleep(ctx);
  }

  private sessions(): SessionStore {
    return (this.sessionStore ??= openSessions(this.ctx.storage.sql, this.runLog(), () => this.delegations()));
  }

  // The run events of #195, which name people by profile and look a backend session up in the registry.
  private runLog(): RunEvents {
    const kv = this.ctx.storage.kv;
    return (this.runEvents ??= new RunEvents(
      this.events(),
      (userId, login) => profileFor(kv, { login, userId }, Date.now, { refreshLogin: false }).id,
      (nativeId) => this.sessions().byNativeId(nativeId)?.id,
    ));
  }

  // The delegations of #192, signed under a key derived from SESSION_SECRET and logged in the same transaction.
  private delegations(): DelegationStore {
    return (this.delegationStore ??= openDelegations(this.ctx.storage.sql, this.events(), this.env.SESSION_SECRET));
  }

  private messages(): MessageStore {
    return (this.messageStore ??= new MessageStore(
      this.ctx.storage.sql,
      Date.now,
      undefined,
      new MessageEvents(
        this.events(),
        (id) => this.sessions().get(id),
        (userId, login) => profileFor(this.ctx.storage.kv, { login, userId }, Date.now, { refreshLogin: false }).id,
      ),
    ));
  }

  // A live run's delegation status and spend, for `wboard_sessions` (#269).
  private readonly runDelegation = (id: string) => {
    const d = this.delegations().get(id);
    if (!d) return undefined;
    const ceiling = d.effective.budgetCeilingCents.value;
    const spend = this.sessions().spendFor(d.id, ceiling);
    return { id: d.id, status: d.status, spentCents: spend.settledCents + spend.reservedCents, ceilingCents: ceiling };
  };

  private readonly hostRuns = (): HostRuns => (this.hostRunStore ??= new HostRuns(this.ctx.storage.kv));

  private events(): EventLog {
    return (this.eventLog ??= new EventLog(durableLogSql(this.ctx.storage), () => this.org || this.ctx.id.name || ""));
  }

  /** fetch serves a request the Worker routed here, which names the org in a header. */
  fetch(request: Request): Promise<Response> {
    this.org = request.headers.get(ORG_HEADER) ?? this.org;
    const path = new URL(request.url).pathname;
    if (path.startsWith(PROFILE_PATH)) return Promise.resolve(handleProfile(request, this.ctx.storage.kv));
    if (path.startsWith(VAULT_PATH)) return handleVault(request, this.ctx.storage.kv);
    if (path.startsWith(CONNECTED_PATH)) return Promise.resolve(handleConnected(request, this.ctx.storage.kv));
    if (path.startsWith(BINDINGS_PATH)) return handleBindings(request, this.ctx.storage.kv);
    if (path.startsWith(CODES_PATH))
      return Promise.resolve(handleCodes(request, (this.codeStore ??= new CodeStore(this.ctx.storage.sql))));
    if (path.startsWith(EVENTS_PATH)) return Promise.resolve(handleEvents(request, this.events()));
    if (path === START_GRANT_PATH)
      return handleStartGrant(request, this.delegations(), this.sessions(), this.env, this.org, this.ctx.storage.kv);
    if (path.startsWith(DELEGATIONS_PATH)) return handleDelegations(request, this.delegations(), this.events());
    if (path.startsWith(SESSIONS_PATH)) return sessions(request, this.sessions(), this.events(), this.delegations());
    if (path.startsWith(HOST_RUNS_PATH)) {
      const sockets = () => this.ctx.getWebSockets().map(hubSocket);
      return handleHostRuns(request, { sockets, runs: this.hostRuns() });
    }
    if (path.startsWith(MESSAGES_PATH)) return handleMessages(request, this.messages());
    const registry = () => ({ held: this.hub.held(), live: this.sessions().live(), delegation: this.runDelegation });
    const store = () => this.messages();
    const kv = this.ctx.storage.kv;
    const profiles = kvProfiles(kv);
    const delegations = delegationsRead(
      () => this.delegations(),
      () => this.sessions(),
    );
    const api = (identify: Identify) => ({ identify, registry, store, profiles, delegations });
    if (path.startsWith(AS_SESSION_PATH)) {
      return handleSessionAccess(request, {
        session: (id) => this.sessions().get(id),
        delegationStatus: (id) => this.delegations().get(id)?.status,
        messagesApi: (inner, who) => handleMessagesApi(inner, api(actingAs(kv, store)(who))),
        presence: (inner, who) => this.hub.fetchAs(inner, who.login, profiles.of(who)),
      });
    }
    if (isExportApi(path)) {
      const org = () => this.org || this.ctx.id.name || "";
      const deps = { org, log: () => this.events(), kv: this.ctx.storage.kv, identify: this.identify };
      return handleExport(request, exportDeps(deps));
    }
    if (isMessagesApi(path)) return handleMessagesApi(request, api(this.identify));
    if (path.startsWith(LEASES_PATH)) return handleLeases(request, this.hub);
    if (path.startsWith(SPEND_PATH)) {
      this.spendStore ??= new SpendStore(this.ctx.storage.sql, Date.now, this.runLog());
      return handleSpend(request, this.spendStore, this.events());
    }
    return this.hub.fetch(request);
  }

  /** webSocketMessage is called by the runtime for each message, waking the object if it hibernated. */
  webSocketMessage(ws: CfWebSocket, message: string | ArrayBuffer): void {
    const socket = hubSocket(ws);
    const text = typeof message === "string" ? message : new TextDecoder().decode(message);
    // A ping, or a registered host's status about a run it was sent (#256, #259); anything else is the hub's.
    hostText(socket, text, this.hostRuns, (hello) => this.hub.message(socket, hello));
  }

  /** webSocketClose is called by the runtime when a socket closes. */
  webSocketClose(ws: CfWebSocket): void {
    this.hub.close(hubSocket(ws));
  }

  /** alarm is called by the runtime when the next lease lapses. */
  alarm(): void {
    this.hub.alarm();
    sweepDelegations(this.delegations());
  }
}
