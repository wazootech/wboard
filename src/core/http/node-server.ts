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
  /** maxBodyBytes refuses a request body over this many bytes with 413. It defaults to MAX_BODY_BYTES. */
  maxBodyBytes?: number;
}

/** MAX_BODY_BYTES is the largest request body served by default: 128 MB, the limit Bun.serve had. */
export const MAX_BODY_BYTES = 128 * 1024 * 1024;

/** BadRequest is thrown for a request that cannot be turned into a Request; it is answered with 400. */
export class BadRequest extends Error {}

/** BodyLimit tracks one request body against its limit. */
export interface BodyLimit {
  max: number;
  /** exceeded is set once the body is known to be over `max`. */
  exceeded: boolean;
}

/** originOf returns the origin for a Host header, or throws BadRequest if it is missing, empty or malformed. */
function originOf(host: string | undefined): string {
  if (!host?.trim()) throw new BadRequest("missing Host header");
  try {
    const shape = /^([A-Za-z0-9._~-]+|\[[0-9A-Fa-f:.]+\])(:\d{1,5})?$/;
    if (shape.test(host)) return new URL(`http://${host}`).origin;
  } catch {
    // Falls through to the error below.
  }
  throw new BadRequest("malformed Host header");
}

/** limitedBody streams an incoming body, erroring once it passes the limit without buffering it. */
function limitedBody(incoming: IncomingMessage, limit: BodyLimit): ReadableStream<Uint8Array> {
  const chunks = incoming[Symbol.asyncIterator]();
  let seen = 0;
  return new ReadableStream({
    async pull(controller) {
      const { done, value } = (await chunks.next()) as IteratorResult<Uint8Array>;
      if (done) return controller.close();
      seen += value.byteLength;
      if (seen > limit.max) {
        limit.exceeded = true;
        return controller.error(new BadRequest("request body too large"));
      }
      controller.enqueue(value);
    },
  });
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
export function toRequest(incoming: IncomingMessage, abort?: AbortController, limit?: BodyLimit): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) {
    if (Array.isArray(value)) for (const each of value) headers.append(name, each);
    else if (value !== undefined) headers.set(name, value);
  }
  const url = `${originOf(incoming.headers.host)}${incoming.url ?? "/"}`;
  const method = incoming.method ?? "GET";
  const bodiless = method === "GET" || method === "HEAD";
  const whole = Readable.toWeb(incoming) as ReadableStream;
  const body = bodiless ? undefined : limit ? limitedBody(incoming, limit) : whole;
  const init: RequestInit & { duplex?: "half" } = { method, headers, body, duplex: "half" };
  if (abort) init.signal = abort.signal;
  try {
    return new Request(url, init);
  } catch {
    throw new BadRequest("malformed request target");
  }
}

/** refuse answers a request that never reached the handler, then closes the connection. */
function refuse(outgoing: ServerResponse, status: number, text: string): void {
  outgoing.statusCode = status;
  outgoing.setHeader("connection", "close");
  outgoing.end(text);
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
  const max = options.maxBodyBytes ?? MAX_BODY_BYTES;
  const server = createServer((incoming, outgoing) => {
    const abort = new AbortController();
    outgoing.on("close", () => abort.abort());
    const limit: BodyLimit = { max, exceeded: Number(incoming.headers["content-length"]) > max };
    void (async () => {
      try {
        if (limit.exceeded) return refuse(outgoing, 413, "Payload Too Large");
        const response = await handler(toRequest(incoming, abort, limit));
        if (limit.exceeded && !outgoing.headersSent) return refuse(outgoing, 413, "Payload Too Large");
        await send(response, outgoing);
      } catch (error) {
        if (outgoing.headersSent) return void outgoing.destroy();
        if (limit.exceeded) return refuse(outgoing, 413, "Payload Too Large");
        if (error instanceof BadRequest) return refuse(outgoing, 400, "Bad Request");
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
