import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";

/** Handler answers one request; it is the same shape `Bun.serve` took as `fetch`. */
export type Handler = (request: Request) => Response | Promise<Response>;

/** ServeFetchOptions say where to listen. */
export interface ServeFetchOptions {
  hostname: string;
  /** port is the port to listen on; 0 picks a free one. */
  port: number;
}

/** FetchServer is a running server. */
export interface FetchServer {
  /** server is the underlying server, for attaching an `upgrade` listener. */
  server: Server;
  /** port is the port it is listening on. */
  port: number;
  /** stop closes the listener and every open connection. */
  stop: () => void;
}

/** toRequest converts an incoming message to a Request whose signal aborts when the socket closes. */
export function toRequest(incoming: IncomingMessage, abort?: AbortController): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) {
    if (Array.isArray(value)) for (const each of value) headers.append(name, each);
    else if (value !== undefined) headers.set(name, value);
  }
  const url = `http://${incoming.headers.host ?? "localhost"}${incoming.url ?? "/"}`;
  const method = incoming.method ?? "GET";
  const body = method === "GET" || method === "HEAD" ? undefined : (Readable.toWeb(incoming) as ReadableStream);
  const init: RequestInit & { duplex?: "half" } = { method, headers, body, duplex: "half" };
  if (abort) init.signal = abort.signal;
  return new Request(url, init);
}

/** send writes a Response to the outgoing message, a chunk at a time, stopping if the client goes away. */
async function send(response: Response, outgoing: ServerResponse): Promise<void> {
  outgoing.statusCode = response.status;
  for (const [name, value] of response.headers) if (name !== "set-cookie") outgoing.setHeader(name, value);
  const cookies = response.headers.getSetCookie();
  if (cookies.length) outgoing.setHeader("set-cookie", cookies);
  outgoing.flushHeaders();
  if (!response.body) return void outgoing.end();
  const reader = response.body.getReader();
  outgoing.on("close", () => void reader.cancel().catch(() => {}));
  try {
    if (outgoing.destroyed) return;
    for (;;) {
      const { done, value } = await reader.read();
      if (done || outgoing.destroyed) break;
      if (!outgoing.write(value)) {
        await new Promise((resolve) => {
          const done = () => {
            outgoing.off("drain", done);
            outgoing.off("close", done);
            resolve(undefined);
          };
          outgoing.once("drain", done);
          outgoing.once("close", done);
        });
        if (outgoing.destroyed) break;
      }
    }
  } catch {
    return void outgoing.destroy();
  } finally {
    void reader.cancel().catch(() => {});
  }
  outgoing.end();
}

/** serveFetch serves a fetch-style handler over node:http. It rejects if the port cannot be bound. */
export function serveFetch(handler: Handler, options: ServeFetchOptions): Promise<FetchServer> {
  const server = createServer((incoming, outgoing) => {
    const abort = new AbortController();
    outgoing.on("close", () => abort.abort());
    void (async () => {
      try {
        await send(await handler(toRequest(incoming, abort)), outgoing);
      } catch {
        if (outgoing.headersSent) return void outgoing.destroy();
        outgoing.statusCode = 500;
        outgoing.end("Internal Server Error");
      }
    })();
  });
  // Streams such as server-sent events stay open for as long as the client does.
  server.requestTimeout = 0;
  server.timeout = 0;
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.hostname, () => {
      server.off("error", reject);
      const port = (server.address() as AddressInfo).port;
      resolve({ server, port, stop: () => (server.close(), server.closeAllConnections()) });
    });
  });
}
