import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import type { Fetch } from "@/core/fetch.ts";
import { serveFetch, toRequest } from "@/core/http/node-server.ts";
import { githubVerifier, type Verify } from "@/presence/auth.ts";
import { authenticate, handlePresence } from "@/presence/router.ts";
import { isPing, PONG_TEXT } from "@/presence/run-wire.ts";
import { RunnerRegistry } from "@/presence/runners.ts";
import { acceptHello, registeredText, snapshotText, SOCKET_PATHS } from "@/presence/sockets.ts";
import { handleSources, SOURCES_PATH } from "@/presence/sources.ts";
import { PresenceStore } from "@/presence/store.ts";
import type { PresenceEvent } from "@/presence/types.ts";

/** ServeOptions configure a presence server. */
export interface ServeOptions {
  org: string;
  hostname: string;
  port: number;
  /** Replaces the GitHub check, for tests. */
  verify?: Verify;
  /** Replaces GitHub for the sources route, for tests. */
  fetch?: Fetch;
  store?: PresenceStore;
  /** Milliseconds between heartbeat rounds; a socket that sent nothing for a round is dropped. Default 30000. */
  heartbeatMs?: number;
  /** expireMs is how often lapsed leases are dropped and told of, for tests. */
  expireMs?: number;
}

/** SocketData is a watcher, or a host that has not yet sent its hello (no id) or has (id). */
type SocketData = { kind: "watch" } | { kind: "runner"; login: string; id?: string };

/** refuse answers an upgrade request with a plain HTTP response and closes the socket. */
async function refuse(socket: Duplex, response: Response): Promise<void> {
  const head = `HTTP/1.1 ${response.status} ${response.statusText || "Error"}\r\nconnection: close\r\n`;
  const body = await response.text();
  const length = `content-length: ${Buffer.byteLength(body)}\r\n`;
  const type = `content-type: ${response.headers.get("content-type") ?? "text/plain"}\r\n`;
  socket.end(`${head}${type}${length}\r\n${body}`);
}

/**
 * startPresenceServer runs the presence API, with `/v1/events` for watchers and `/v1/runner` (the old wire name) for
 * hosts. State lives in memory.
 */
export async function startPresenceServer(options: ServeOptions): Promise<{ url: string; stop: () => void }> {
  const store = options.store ?? new PresenceStore();
  const runners = new RunnerRegistry();
  const verify = options.verify ?? githubVerifier(options.org);
  const watchers = new Set<WebSocket>();
  const send = (event: PresenceEvent) => {
    const text = JSON.stringify(event);
    for (const socket of watchers) socket.send(text);
  };
  // Watchers drop a name on a release, so a lease still held under it, such as a claim made after the last one lapsed
  // and before the timer told of it, is sent again, as the hosted hub does.
  const broadcast = (event: PresenceEvent) => {
    send(event);
    if (event.type !== "release") return;
    for (const record of store.list()) if (record.task === event.task) send({ type: "put", record });
  };
  const timer = setInterval(() => {
    for (const task of store.expire()) broadcast({ type: "release", task });
  }, options.expireMs ?? 15_000);
  const alive = new WeakSet<WebSocket>();
  const heartbeat = setInterval(() => {
    for (const socket of wss.clients) {
      if (!alive.has(socket)) {
        socket.terminate();
        continue;
      }
      alive.delete(socket);
      socket.ping();
    }
  }, options.heartbeatMs ?? 30_000);
  // Clients only send small hello, ping and status messages.
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  const attach = (socket: WebSocket, data: SocketData) => {
    // A bad frame emits `error`; without a listener it would stop the process. `close` still follows.
    socket.on("error", () => {});
    alive.add(socket);
    socket.on("pong", () => alive.add(socket));
    socket.on("message", () => alive.add(socket));
    if (data.kind === "watch") {
      watchers.add(socket);
      socket.send(snapshotText(store));
    }
    socket.on("close", () => {
      watchers.delete(socket);
      if (data.kind === "runner" && data.id) runners.remove(data.id);
    });
    socket.on("message", (raw) => {
      const text = String(raw);
      if (isPing(text)) return socket.send(PONG_TEXT);
      if (data.kind !== "runner" || data.id) return;
      const result = acceptHello(runners, data.login, text, (message) => socket.send(message));
      if ("close" in result) return socket.close(1003, result.close);
      data.id = result.id;
      socket.send(registeredText(result.id));
    });
  };
  const upgrade = async (incoming: IncomingMessage, socket: Duplex, head: Buffer) => {
    // Node removes its own listeners before `upgrade`; a reset while we await would otherwise be unhandled.
    socket.on("error", () => socket.destroy());
    let request: Request;
    try {
      request = toRequest(incoming);
    } catch {
      return void (await refuse(socket, new Response("Bad Request", { status: 400 })));
    }
    const kind = SOCKET_PATHS[new URL(request.url).pathname];
    if (!kind) return void (await refuse(socket, await handlePresence(request, { store, runners, verify, broadcast })));
    const login = await authenticate(request, verify);
    if (login instanceof Response) return void (await refuse(socket, login));
    const data: SocketData = kind === "watch" ? { kind } : { kind, login };
    wss.handleUpgrade(incoming, socket, head, (ws) => attach(ws, data));
  };
  const server = await serveFetch(
    async (request) => {
      const path = new URL(request.url).pathname;
      if (path === SOURCES_PATH) return handleSources(request, { org: options.org, verify, fetch: options.fetch });
      if (!SOCKET_PATHS[path]) {
        return handlePresence(request, { store, runners, verify, broadcast });
      }
      const login = await authenticate(request, verify);
      if (login instanceof Response) return login;
      return new Response("expected a WebSocket upgrade", { status: 426 });
    },
    { hostname: options.hostname, port: options.port },
  );
  server.server.on(
    "upgrade",
    (incoming, socket, head) =>
      void upgrade(incoming, socket, head).catch(() =>
        refuse(socket, new Response("Internal Server Error", { status: 500 })).catch(() => socket.destroy()),
      ),
  );
  return {
    url: `http://${options.hostname}:${server.port}`,
    stop: () => {
      clearInterval(timer);
      clearInterval(heartbeat);
      for (const client of wss.clients) client.terminate();
      server.stop();
    },
  };
}
