import type { DurableObjectState, WebSocket as CfWebSocket } from "@cloudflare/workers-types";
import { githubIdentifier, type Identify } from "@/presence/auth.ts";
import { orUnavailable } from "@/presence/unavailable.ts";
import { type HubHost, PresenceHub } from "@/worker/hub.ts";
import { answerPingsAsleep, hubSocket, stateHost } from "@/worker/presence-host.ts";
import { CONNECTED_PATH, handleConnected } from "@/worker/connected.ts";
import { CODES_PATH, CodeStore, handleCodes } from "@/worker/codes.ts";
import { ORG_HEADER } from "@/worker/route.ts";
import { rememberUser } from "@/worker/known-users.ts";
import { adoptOnce } from "@/worker/message-adopt.ts";
import { handleProfile, PROFILE_PATH, profileFor } from "@/worker/profile.ts";
import { handleEventsApi } from "@/worker/export-deps.ts";
import { isExportApi } from "@/worker/export-route.ts";
import { kvProfiles } from "@/worker/profiles.ts";
import { handleLeases, LEASES_PATH } from "@/worker/leases.ts";
import type { MessageStore } from "@/worker/messages.ts";
import { openMessages } from "@/worker/messages-open.ts";
import { handleMessagesApi, isMessagesApi } from "@/worker/messages-api.ts";
import { handleMessages, MESSAGES_PATH } from "@/worker/messages-route.ts";
import { AS_SESSION_PATH, handleSessionAccess } from "@/worker/session-access.ts";
import { RunEvents } from "@/worker/run-events.ts";
import { RunStore } from "@/worker/runs.ts";
import { isRunsPath } from "@/worker/runs-route.ts";
import { handleSpend, SPEND_PATH, SpendStore } from "@/worker/spend.ts";
import { durableLogSql, EventLog } from "@/worker/event-log.ts";
import { EVENTS_PATH, routeEvents } from "@/worker/events-route.ts";
import { handleVault, VAULT_PATH } from "@/worker/vault.ts";
import { BINDINGS_PATH, handleBindings } from "@/worker/bindings.ts";
import { actingAs } from "@/worker/acting-as.ts";
import { START_GRANT_PATH } from "@/worker/start-grant.ts";
import { handleStartGrant } from "@/worker/start-grant-route.ts";
import { openRuns } from "@/worker/delegation-guard.ts";
import type { DelegationStore } from "@/worker/delegations.ts";
import { DELEGATIONS_PATH, handleDelegations, openDelegations, sweepDelegations } from "@/worker/delegations-route.ts";
import { delegationsRead } from "@/worker/delegations-api.ts";
import { HostRuns } from "@/worker/host-runs.ts";
import { handleHostRuns, HOST_RUNS_PATH, hostText } from "@/worker/host-runs-route.ts";
import { waiverView } from "@/worker/waiver-withdraw.ts";
import { handleWaivers, openWaivers, WAIVERS_PATH } from "@/worker/waiver-route.ts";
import type { WaiverStore } from "@/worker/waiver-store.ts";
import { handleWaiverSign, isWaiverSignPath } from "@/worker/waiver-sign.ts";
import { handleEvidenceAt, isEvidencePath } from "@/worker/evidence-route.ts";
import { runsAt, registryOf } from "@/worker/seal-route.ts";
import { handleRepositories, REPOSITORIES_PATH } from "@/worker/repository-route.ts";
import type { RunRecord } from "@/core/run.ts";
import type { CheckpointSeal } from "@/core/seal/types.ts";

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
  private sessionStore?: RunStore;
  private messageStore?: MessageStore;
  private eventLog?: EventLog;
  private runEvents?: RunEvents;
  private hostRunStore?: HostRuns;
  private delegationStore?: DelegationStore;
  private waiverStore?: WaiverStore;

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

  constructor(
    private readonly ctx: DurableObjectState,
    private readonly env: { SESSION_SECRET?: string } = {},
  ) {
    const host = stateHost(ctx, () => this.sessions(), this.profileOf);
    this.hub = new PresenceHub(host, async (token) => (await this.identify(token))?.login);
    answerPingsAsleep(ctx);
  }

  private sessions(): RunStore {
    return (this.sessionStore ??= openRuns(this.ctx.storage.sql, this.runLog(), () => this.delegations()));
  }

  // The run events of #195, which name people by profile and look a backend session up in the registry.
  private runLog(): RunEvents {
    const kv = this.ctx.storage.kv;
    return (this.runEvents ??= new RunEvents(
      this.events(),
      (userId, login) => profileFor(kv, { login, userId }, Date.now, { refreshLogin: false }).id,
      (nativeId) => this.sessions().byNativeId(nativeId),
    ));
  }

  // The delegations of #192, signed under a key derived from SESSION_SECRET and logged in the same transaction.
  private readonly delegations = (): DelegationStore =>
    (this.delegationStore ??= openDelegations(this.ctx.storage.sql, this.events(), this.env.SESSION_SECRET));

  private spend(): SpendStore {
    return (this.spendStore ??= new SpendStore(this.ctx.storage.sql, Date.now, this.runLog()));
  }

  private messages(): MessageStore {
    return (this.messageStore ??= openMessages(this.ctx.storage, this.events(), (id) => this.sessions().get(id)));
  }

  private readonly hostRuns = (): HostRuns => (this.hostRunStore ??= new HostRuns(this.ctx.storage.kv));

  private waivers(): WaiverStore {
    return (this.waiverStore ??= openWaivers(this.ctx.storage.sql, this.events(), this.env.SESSION_SECRET));
  }

  // The org a request named, or the object's own name when none has yet.
  private readonly orgName = () => this.org || this.ctx.id.name || "";

  private events = (): EventLog => (this.eventLog ??= new EventLog(durableLogSql(this.ctx.storage), this.orgName));

  /** fetch serves a request the Worker routed here, which names the org in a header. */
  async fetch(request: Request): Promise<Response> {
    try {
      return await this.route(request);
    } catch (error) {
      return orUnavailable(error);
    }
  }

  private route(request: Request): Promise<Response> {
    this.org = request.headers.get(ORG_HEADER) ?? this.org;
    const path = new URL(request.url).pathname;
    // The repository registry of #250, and the names its backfill report lists.
    if (path.startsWith(REPOSITORIES_PATH)) return handleRepositories(request, this.ctx.storage, this.events);
    if (path.startsWith(PROFILE_PATH)) return Promise.resolve(handleProfile(request, this.ctx.storage.kv));
    if (path.startsWith(VAULT_PATH)) return handleVault(request, this.ctx.storage.kv);
    if (path.startsWith(CONNECTED_PATH)) return Promise.resolve(handleConnected(request, this.ctx.storage.kv));
    if (path.startsWith(BINDINGS_PATH)) return handleBindings(request, this.ctx.storage.kv);
    if (path.startsWith(CODES_PATH))
      return Promise.resolve(handleCodes(request, (this.codeStore ??= new CodeStore(this.ctx.storage.sql))));
    if (path.startsWith(EVENTS_PATH)) return routeEvents(request, this.events());
    if (path === START_GRANT_PATH) {
      const [delegations, sessions, kv] = [this.delegations(), this.sessions(), this.ctx.storage.kv];
      const stores = { delegations, sessions, kv, held: () => this.hub.held() };
      return handleStartGrant(request, stores, this.env, this.org);
    }
    if (path.startsWith(DELEGATIONS_PATH)) return handleDelegations(request, this.delegations(), this.events());
    if (path.startsWith(WAIVERS_PATH)) return handleWaivers(request, this.waivers());
    if (isWaiverSignPath(path)) return handleWaiverSign(request, this.waivers(), this.ctx.storage.kv);
    if (isEvidencePath(path)) return handleEvidenceAt(request, this.ctx.storage, this.events());
    if (isRunsPath(path)) {
      const waiverOf = (run: RunRecord, s: CheckpointSeal[]) => waiverView(this.waivers(), this.ctx.storage.kv, run, s);
      return runsAt(request, this.sessions(), this.events(), this.delegations(), this.ctx.storage, waiverOf);
    }
    if (path.startsWith(HOST_RUNS_PATH))
      return handleHostRuns(request, { sockets: () => this.ctx.getWebSockets().map(hubSocket), runs: this.hostRuns() });
    const delegations = delegationsRead(this.delegations.bind(this), this.sessions.bind(this));
    const registry = () => registryOf(this.hub, this.sessions(), delegations, this.ctx.storage, this.events());
    if (path.startsWith(MESSAGES_PATH)) return handleMessages(request, this.messages(), registry);
    const store = this.messages.bind(this);
    const profiles = kvProfiles(this.ctx.storage.kv);
    const api = (identify: Identify) => ({ identify, registry, store, profiles, delegations });
    if (path.startsWith(AS_SESSION_PATH)) {
      return handleSessionAccess(request, {
        session: (id) => this.sessions().get(id),
        delegationStatus: (id) => this.delegations().get(id)?.status,
        messagesApi: (inner, who) => handleMessagesApi(inner, api(actingAs(this.ctx.storage.kv, store)(who))),
        presence: (inner, who) => this.hub.fetchAs(inner, who.login, profiles.of(who)),
      });
    }
    if (isExportApi(path)) {
      const host = { org: this.orgName, log: () => this.events(), ...this.env, identify: this.identify };
      return handleEventsApi(request, { ...host, storage: this.ctx.storage });
    }
    if (isMessagesApi(path)) return handleMessagesApi(request, api(this.identify));
    if (path.startsWith(LEASES_PATH)) return handleLeases(request, this.hub);
    if (path.startsWith(SPEND_PATH)) return handleSpend(request, this.spend(), this.events());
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
