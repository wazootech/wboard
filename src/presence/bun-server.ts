import type { ServerWebSocket } from "bun";
import { githubVerifier, type Verify } from "@/presence/auth.ts";
import { authenticate, handlePresence } from "@/presence/router.ts";
import { PresenceStore } from "@/presence/store.ts";
import type { PresenceEvent } from "@/presence/types.ts";

/** ServeOptions configure a presence server. */
export interface ServeOptions {
  org: string;
  hostname: string;
  port: number;
  /** Replaces the GitHub check, for tests. */
  verify?: Verify;
  store?: PresenceStore;
}

/** startPresenceServer runs the presence API and its `/v1/events` WebSocket on Bun. State lives in memory. */
export function startPresenceServer(options: ServeOptions): { url: string; stop: () => void } {
  const store = options.store ?? new PresenceStore();
  const verify = options.verify ?? githubVerifier(options.org);
  const watchers = new Set<ServerWebSocket<unknown>>();
  const broadcast = (event: PresenceEvent) => {
    const text = JSON.stringify(event);
    for (const socket of watchers) socket.send(text);
  };
  const timer = setInterval(() => {
    for (const task of store.expire()) broadcast({ type: "release", task });
  }, 15_000);
  const server = Bun.serve({
    hostname: options.hostname,
    port: options.port,
    async fetch(request, bunServer) {
      if (new URL(request.url).pathname !== "/v1/events") return handlePresence(request, { store, verify, broadcast });
      const login = await authenticate(request, verify);
      if (login instanceof Response) return login;
      if (bunServer.upgrade(request, { data: undefined })) return undefined;
      return new Response("expected a WebSocket upgrade", { status: 426 });
    },
    websocket: {
      open(socket) {
        watchers.add(socket);
        socket.send(JSON.stringify({ type: "snapshot", records: store.list() } satisfies PresenceEvent));
      },
      close(socket) {
        watchers.delete(socket);
      },
      message() {},
    },
  });
  return {
    url: `http://${options.hostname}:${server.port}`,
    stop: () => (clearInterval(timer), server.stop(true)),
  };
}
