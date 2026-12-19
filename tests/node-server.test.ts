import { afterAll, describe, expect, test } from "bun:test";
import type { IncomingMessage } from "node:http";
import { connect } from "node:net";
import { Readable } from "node:stream";
import { WebSocket } from "ws";
import { serveFetch, toRequest } from "@/core/http/node-server.ts";
import { startPresenceServer } from "@/presence/server.ts";
import { readLines, streamLines } from "@/web/ndjson.ts";
import { serve } from "@/web/server.ts";

/** nonce is a random WebSocket handshake value. */
const nonce = () => Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64");

const secondLine = Promise.withResolvers<void>();
const adapter = await serveFetch(
  async (request) => {
    const url = new URL(request.url);
    if (url.pathname === "/lines") {
      return streamLines<number>(async (emit) => {
        emit(1);
        await secondLine.promise;
        emit(2);
      });
    }
    if (url.pathname === "/echo") return new Response(await request.text(), { status: 201 });
    return new Response("nope", { status: 404 });
  },
  { hostname: "127.0.0.1", port: 0 },
);
const seen: string[] = [];
const presence = await startPresenceServer({
  org: "acme",
  hostname: "127.0.0.1",
  port: 0,
  verify: async (token) => (seen.push(token), token.startsWith("t-ada") ? "ada" : undefined),
});
afterAll(() => (adapter.stop(), presence.stop()));

describe("node server adapter", () => {
  test("streams NDJSON a line at a time", async () => {
    const response = await fetch(`http://127.0.0.1:${adapter.port}/lines`);
    const values: unknown[] = [];
    const first = Promise.withResolvers<void>();
    const done = readLines(response, (value) => {
      values.push(value);
      if (values.length === 1) first.resolve();
    });
    // The first line must arrive while the handler is still holding the second back.
    await first.promise;
    expect(values).toEqual([1]);
    secondLine.resolve();
    await done;
    expect(values).toEqual([1, 2]);
  });

  test("keeps an idle event stream open, and unsubscribes when the client leaves", async () => {
    let notify = () => {};
    const unsubscribed = Promise.withResolvers<void>();
    const web = await serve(
      {
        board: async () => [],
        subscribe: (callback) => {
          notify = callback;
          return () => unsubscribed.resolve();
        },
      },
      0,
    );
    try {
      const abort = new AbortController();
      const response = await fetch(`${web.url}/api/events`, { signal: abort.signal });
      const reader = response.body!.getReader();
      await new Promise((resolve) => setTimeout(resolve, 300));
      notify();
      let text = "";
      while (!text.includes("event: change")) text += new TextDecoder().decode((await reader.read()).value);
      abort.abort();
      await unsubscribed.promise;
    } finally {
      web.stop();
    }
  });

  test("serve falls back to a free port when the requested one is taken", async () => {
    const web = await serve({ board: async () => [] }, adapter.port);
    try {
      expect(web.url).not.toContain(`:${adapter.port}`);
      expect((await fetch(`${web.url}/api/board`)).status).toBe(200);
    } finally {
      web.stop();
    }
  });

  test("passes the request body and status through", async () => {
    const response = await fetch(`http://127.0.0.1:${adapter.port}/echo`, { method: "POST", body: "hi" });
    expect(response.status).toBe(201);
    expect(await response.text()).toBe("hi");
  });

  test("listening on a port in use rejects", async () => {
    await expect(serveFetch(() => new Response("x"), { hostname: "127.0.0.1", port: adapter.port })).rejects.toThrow();
  });
});

/** raw sends bytes to a server and returns the first line of its answer. */
async function raw(port: number, bytes: string): Promise<string> {
  const socket = connect(port, "127.0.0.1");
  const chunks: Buffer[] = [];
  socket.on("data", (chunk) => chunks.push(chunk));
  socket.on("error", () => {});
  const closed = new Promise((resolve) => socket.on("close", resolve));
  socket.write(bytes);
  await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, 500))]);
  socket.destroy();
  return Buffer.concat(chunks).toString().split("\r\n")[0] ?? "";
}

describe("node server adapter limits", () => {
  test("answers 400 for a missing, empty or malformed Host", async () => {
    for (const host of ["", "Host: \r\n", "Host: a b\r\n", "Host: a/b\r\n", "Host: u@h\r\n"]) {
      expect(await raw(adapter.port, `GET /echo HTTP/1.1\r\n${host}Connection: close\r\n\r\n`)).toContain("400");
    }
    const good = "GET /echo HTTP/1.1\r\nHost: localhost:80\r\nConnection: close\r\n\r\n";
    expect(await raw(adapter.port, good)).toContain("201");
  });

  test("answers 400 to an upgrade with a malformed Host", async () => {
    const lines = ["GET /v1/events HTTP/1.1", "Host: a/b", "Connection: Upgrade", "Upgrade: websocket"];
    const head = [...lines, "Sec-WebSocket-Version: 13", `Sec-WebSocket-Key: ${nonce()}`, "", ""].join("\r\n");
    expect(await raw(Number(new URL(presence.url).port), head)).toContain("400");
  });

  test("reads a body only through the limited stream", async () => {
    const incoming = Object.assign(Readable.from([Buffer.from("ab"), Buffer.from("cd")]), {
      headers: { host: "x" },
      method: "POST",
      url: "/",
    }) as unknown as IncomingMessage;
    const request = toRequest(incoming, undefined, { max: 100, exceeded: false });
    expect(incoming.listenerCount("data")).toBe(0);
    expect(await request.text()).toBe("abcd");
  });

  test("answers 413 for a body over the limit, declared or streamed", async () => {
    const small = await serveFetch(async (request) => new Response(await request.text()), {
      hostname: "127.0.0.1",
      port: 0,
      maxBodyBytes: 8,
    });
    try {
      const url = `http://127.0.0.1:${small.port}/`;
      const ok = await fetch(url, { method: "POST", body: "12345678" });
      expect([ok.status, await ok.text()]).toEqual([200, "12345678"]);
      expect((await fetch(url, { method: "POST", body: "123456789" })).status).toBe(413);
      const head = "POST / HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n";
      expect(await raw(small.port, `${head}5\r\n12345\r\n5\r\n67890\r\n0\r\n\r\n`)).toContain("413");
    } finally {
      small.stop();
    }
  });
});

describe("WebSocket paths", () => {
  /** open connects with an authorization header and resolves with the first message. */
  function open(path: string, token: string, send?: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`${presence.url.replace(/^http/, "ws")}${path}`, {
        headers: { authorization: `bearer ${token}` },
      });
      ws.onopen = () => send && ws.send(send);
      ws.onmessage = (message) => (ws.close(), resolve(String(message.data)));
      ws.onerror = (error) => reject(error.error ?? error);
    });
  }

  test("watchers get a snapshot, and the authorization header reaches the server", async () => {
    expect(await open("/v1/events", "t-ada")).toContain("snapshot");
    expect(seen).toContain("t-ada");
  });

  test("hosts get registered after a hello, and the authorization header reaches the server", async () => {
    const hello = JSON.stringify({ machine: "m", harnesses: ["codex"] });
    const text = await open("/v1/runner", "t-ada-host", hello);
    expect(text).toContain("registered");
    expect(seen).toContain("t-ada-host");
  });

  test("a bad token is refused", async () => {
    await expect(open("/v1/events", "t-bad")).rejects.toBeDefined();
  });

  test("a malformed frame drops that socket and leaves the server up", async () => {
    const url = new URL(presence.url);
    const socket = connect(Number(url.port), url.hostname);
    socket.on("error", () => {});
    const closed = new Promise((resolve) => socket.once("close", resolve));
    const upgraded = new Promise((resolve) => socket.once("data", resolve));
    socket.write(
      "GET /v1/events HTTP/1.1\r\nhost: x\r\nupgrade: websocket\r\nconnection: Upgrade\r\n" +
        `sec-websocket-key: ${nonce()}\r\nsec-websocket-version: 13\r\nauthorization: bearer t-ada\r\n\r\n`,
    );
    await upgraded;
    // A masked frame with RSV1 set, which no extension negotiated.
    socket.write(Buffer.from([0xc1, 0x80, 0, 0, 0, 0]));
    await closed;
    expect((await fetch(`${presence.url}/healthz`)).status).toBe(200);
  });

  test("a client that resets while the token is checked leaves the server up", async () => {
    const release = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    const slow = await startPresenceServer({
      org: "acme",
      hostname: "127.0.0.1",
      port: 0,
      verify: async () => (entered.resolve(), await release.promise, "ada"),
    });
    try {
      const url = new URL(slow.url);
      const socket = connect(Number(url.port), url.hostname);
      socket.on("error", () => {});
      socket.write(
        "GET /v1/events HTTP/1.1\r\nhost: x\r\nupgrade: websocket\r\nconnection: Upgrade\r\n" +
          `sec-websocket-key: ${nonce()}\r\nsec-websocket-version: 13\r\nauthorization: bearer t\r\n\r\n`,
      );
      await entered.promise;
      socket.resetAndDestroy();
      release.resolve();
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect((await fetch(`${slow.url}/healthz`)).status).toBe(200);
    } finally {
      slow.stop();
    }
  });
});
