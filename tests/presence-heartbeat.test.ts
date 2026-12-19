import { afterAll, describe, expect, test } from "bun:test";
import { WebSocket } from "ws";
import { serveFetch } from "@/core/http/node-server.ts";
import { startPresenceServer } from "@/presence/server.ts";

const presence = await startPresenceServer({
  org: "acme",
  hostname: "127.0.0.1",
  port: 0,
  heartbeatMs: 100,
  verify: async (token) => (token === "t-ada" ? "ada" : undefined),
});
const adapter = await serveFetch(() => new Response("x"), { hostname: "127.0.0.1", port: 0 });
afterAll(() => (presence.stop(), adapter.stop()));

/** connectHost opens a host socket that registers, optionally ignoring the server's pings. */
async function connectHost(autoPong: boolean): Promise<{ ws: WebSocket; closed: Promise<void> }> {
  const ws = new WebSocket(`${presence.url.replace(/^http/, "ws")}/v1/runner`, {
    headers: { authorization: "bearer t-ada" },
    autoPong,
  });
  const closed = new Promise<void>((resolve) => ws.on("close", () => resolve()));
  await new Promise<void>((resolve, reject) => {
    ws.on("open", () => ws.send(JSON.stringify({ machine: "m", harnesses: ["codex"] })));
    ws.on("message", () => resolve());
    ws.on("error", reject);
  });
  return { ws, closed };
}

/** listed counts the hosts the server still lists. */
async function listed(): Promise<number> {
  const response = await fetch(`${presence.url}/v1/runners`, { headers: { authorization: "bearer t-ada" } });
  return ((await response.json()) as unknown[]).length;
}

describe("heartbeat", () => {
  test("a host that never answers pings is dropped from the registry", async () => {
    const { closed } = await connectHost(false);
    expect(await listed()).toBe(1);
    await closed;
    expect(await listed()).toBe(0);
  });

  test("an idle host that answers pings stays connected", async () => {
    const { ws } = await connectHost(true);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(ws.readyState).toBe(WebSocket.OPEN);
    expect(await listed()).toBe(1);
    ws.close();
  });
});

describe("adapter timeouts", () => {
  test("requestTimeout and timeout are off", () => {
    expect(adapter.server.requestTimeout).toBe(0);
    expect(adapter.server.timeout).toBe(0);
  });
});
