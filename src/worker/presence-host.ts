import type {
  DurableObjectState,
  WebSocket as CfWebSocket,
  WebSocketRequestResponsePair,
} from "@cloudflare/workers-types";
import { PING_TEXT, PONG_TEXT } from "@/presence/run-wire.ts";
import type { PresenceRecord } from "@/presence/types.ts";
import { markConnected } from "@/worker/connected.ts";
import type { HubHost, HubSocket, SocketTag } from "@/worker/hub.ts";
import type { SessionStore } from "@/worker/sessions.ts";

const RECORDS = "records";

/** WebSocketPairClass is the Workers runtime's WebSocketPair, which the Bun types this repo checks with lack. */
type WebSocketPairClass = new () => { 0: CfWebSocket; 1: CfWebSocket };

/** PairClass is the Workers runtime's WebSocketRequestResponsePair, which the Bun types this repo checks with lack. */
type PairClass = new (request: string, response: string) => WebSocketRequestResponsePair;

/**
 * answerPingsAsleep has the runtime answer a host's ping itself (#259), so a ping every 30 seconds never wakes the
 * hibernating object. Where the runtime has no auto-response, the object answers when the ping reaches it.
 */
export function answerPingsAsleep(ctx: DurableObjectState): void {
  const Pair = (globalThis as unknown as { WebSocketRequestResponsePair?: PairClass }).WebSocketRequestResponsePair;
  if (Pair) ctx.setWebSocketAutoResponse(new Pair(PING_TEXT, PONG_TEXT));
}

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
