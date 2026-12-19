import { afterAll, describe, expect, test } from "bun:test";
import { WebSocket } from "ws";
import { serveFetch } from "@/core/http/node-server.ts";
import { startPresenceServer } from "@/presence/server.ts";
import { readLines, streamLines } from "@/web/ndjson.ts";

const adapter = await serveFetch(
  async (request) => {
    const url = new URL(request.url);
    if (url.pathname === "/lines") {
      return streamLines<number>(async (emit) => {
        emit(1);
        await new Promise((resolve) => setTimeout(resolve, 50));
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
  verify: async (token) => (seen.push(token), token === "t-ada" ? "ada" : undefined),
});
afterAll(() => (adapter.stop(), presence.stop()));

describe("node server adapter", () => {
  test("streams NDJSON a line at a time", async () => {
    const response = await fetch(`http://127.0.0.1:${adapter.port}/lines`);
    const values: unknown[] = [];
    await readLines(response, (value) => values.push(value));
    expect(values).toEqual([1, 2]);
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
    const text = await open("/v1/runner", "t-ada", hello);
    expect(text).toContain("registered");
  });

  test("a bad token is refused", async () => {
    await expect(open("/v1/events", "t-bad")).rejects.toBeDefined();
  });
});
