import type { DurableObjectState, WebSocket as CfWebSocket } from "@cloudflare/workers-types";
import type { PresenceRecord } from "@/presence/types.ts";
import { markConnected } from "@/worker/connected.ts";
import type { HubHost, HubSocket, SocketTag } from "@/worker/hub.ts";
import type { SessionStore } from "@/worker/sessions.ts";

const RECORDS = "records";

/** WebSocketPairClass is the Workers runtime's WebSocketPair, which the Bun types this repo checks with lack. */
type WebSocketPairClass = new () => { 0: CfWebSocket; 1: CfWebSocket };

export function hubSocket(ws: CfWebSocket): HubSocket {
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

export function stateHost(
  ctx: DurableObjectState,
  sessions: () => SessionStore,
  profileOf: HubHost["profileOf"],
): HubHost {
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
