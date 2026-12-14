import type { DurableObjectState, WebSocket as CfWebSocket } from "@cloudflare/workers-types";
import { githubVerifier, type Verify } from "@/presence/auth.ts";
import type { PresenceRecord } from "@/presence/types.ts";
import { type HubHost, type HubSocket, PresenceHub, type SocketTag } from "@/worker/hub.ts";
import { CODES_PATH, CodeStore, handleCodes } from "@/worker/codes.ts";
import { ORG_HEADER } from "@/worker/route.ts";
import { handleSpend, SPEND_PATH, SpendStore } from "@/worker/spend.ts";
import { handleVault, VAULT_PATH } from "@/worker/vault.ts";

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

function stateHost(ctx: DurableObjectState): HubHost {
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
  };
}

/**
 * PresenceObject is one org's presence server as a SQLite-backed Durable Object. Its WebSockets hibernate, so an idle
 * board costs nothing; records live in storage and lapsed leases are dropped by an alarm.
 */
export class PresenceObject {
  private org = "";
  private verifier?: Verify;
  private readonly hub: PresenceHub;
  private spendStore?: SpendStore;
  private codeStore?: CodeStore;

  constructor(private readonly ctx: DurableObjectState) {
    this.hub = new PresenceHub(stateHost(ctx), (token) => (this.verifier ??= githubVerifier(this.org))(token));
  }

  /** fetch serves a request the Worker routed here, which names the org in a header. */
  fetch(request: Request): Promise<Response> {
    this.org = request.headers.get(ORG_HEADER) ?? this.org;
    const path = new URL(request.url).pathname;
    if (path.startsWith(VAULT_PATH)) return handleVault(request, this.ctx.storage.kv);
    if (path.startsWith(CODES_PATH)) {
      this.codeStore ??= new CodeStore(this.ctx.storage.sql);
      return Promise.resolve(handleCodes(request, this.codeStore));
    }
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
