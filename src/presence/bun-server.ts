import type { ServerWebSocket } from "bun";
import { githubVerifier, type Verify } from "@/presence/auth.ts";
import { authenticate, handlePresence } from "@/presence/router.ts";
import { isPing, PONG_TEXT } from "@/presence/run-wire.ts";
import { RunnerRegistry } from "@/presence/runners.ts";
import { acceptHello, registeredText, snapshotText, SOCKET_PATHS } from "@/presence/sockets.ts";
import { PresenceStore } from "@/presence/store.ts";
import { eventOnWire, type PresenceEvent } from "@/presence/types.ts";

/** ServeOptions configure a presence server. */
export interface ServeOptions {
  org: string;
  hostname: string;
  port: number;
  /** Replaces the GitHub check, for tests. */
  verify?: Verify;
  store?: PresenceStore;
}

/** Socket is a watcher, or a host that has not yet sent its hello (no id) or has (id). */
type Socket = ServerWebSocket<{ kind: "watch" } | { kind: "runner"; login: string; id?: string }>;

/**
 * startPresenceServer runs the presence API on Bun, with `/v1/events` for watchers and `/v1/runner` (the old wire name) for hosts.
 * State lives in memory.
 */
export function startPresenceServer(options: ServeOptions): { url: string; stop: () => void } {
  const store = options.store ?? new PresenceStore();
  const runners = new RunnerRegistry();
  const verify = options.verify ?? githubVerifier(options.org);
  const watchers = new Set<Socket>();
  const broadcast = (event: PresenceEvent) => {
    const text = JSON.stringify(eventOnWire(event));
    for (const socket of watchers) socket.send(text);
  };
  const timer = setInterval(() => {
    for (const task of store.expire()) broadcast({ type: "release", task });
  }, 15_000);
  const server = Bun.serve({
    hostname: options.hostname,
    port: options.port,
    async fetch(request, bunServer) {
      const kind = SOCKET_PATHS[new URL(request.url).pathname];
      if (!kind) return handlePresence(request, { store, runners, verify, broadcast });
      const login = await authenticate(request, verify);
      if (login instanceof Response) return login;
      const data = kind === "watch" ? { kind } : { kind, login };
      if (bunServer.upgrade(request, { data })) return undefined;
      return new Response("expected a WebSocket upgrade", { status: 426 });
    },
    websocket: {
      data: {} as Socket["data"],
      open(socket: Socket) {
        if (socket.data.kind !== "watch") return;
        watchers.add(socket);
        socket.send(snapshotText(store));
      },
      close(socket: Socket) {
        watchers.delete(socket);
        if (socket.data.kind === "runner" && socket.data.id) runners.remove(socket.data.id);
      },
      message(socket: Socket, text) {
        const data = socket.data;
        if (isPing(String(text))) return void socket.send(PONG_TEXT);
        if (data.kind !== "runner" || data.id) return;
        const result = acceptHello(runners, data.login, String(text), (message) => socket.send(message));
        if ("close" in result) return void socket.close(1003, result.close);
        data.id = result.id;
        socket.send(registeredText(result.id));
      },
    },
  });
  return {
    url: `http://${options.hostname}:${server.port}`,
    stop: () => (clearInterval(timer), server.stop(true)),
  };
}
