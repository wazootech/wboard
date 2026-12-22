import { expect, test } from "bun:test";
import { WebSocket } from "ws";
import { startPresenceServer } from "@/presence/server.ts";
import { PresenceStore } from "@/presence/store.ts";
import { LEASE_MS } from "@/presence/types.ts";

test("a claim taken before the timer told of the last lease's lapse stays with watchers", async () => {
  let now = 1000;
  const store = new PresenceStore(() => now);
  const logins: Record<string, string> = { "t-ada": "ada", "t-bo": "bo" };
  const verify = async (token: string) => logins[token];
  const options = { org: "acme", hostname: "127.0.0.1", port: 0, verify, store, expireMs: 100 };
  const server = await startPresenceServer(options);
  const seen: { type: string; record?: { login: string } }[] = [];
  const headers = { authorization: "bearer t-ada" };
  const watcher = new WebSocket(`${server.url.replace(/^http/, "ws")}/v1/events`, { headers });
  watcher.on("message", (raw) => seen.push(JSON.parse(String(raw))));
  await new Promise((resolve) => watcher.once("message", resolve));
  const claim = (token: string) =>
    fetch(`${server.url}/v1/presence/acme/app/1`, {
      method: "PUT",
      headers: { authorization: `bearer ${token}` },
      body: JSON.stringify({ harness: "human", session: token }),
    });
  expect((await claim("t-ada")).status).toBe(200);
  now += LEASE_MS;
  expect((await claim("t-bo")).status).toBe(200);
  for (let waited = 0; !seen.some((e) => e.type === "release") && waited < 3000; waited += 20) await Bun.sleep(20);
  await Bun.sleep(50);
  // Whatever a watcher was told last about the item, it is that bo holds it.
  expect(seen.at(-1)).toMatchObject({ type: "put", record: { login: "bo" } });
  expect(seen.map((e) => e.type)).toContain("release");
  watcher.close();
  server.stop();
});
