import { afterAll, expect, test } from "bun:test";
import { holdInput } from "@/commands/claim.ts";
import { startPresenceServer } from "@/presence/server.ts";
import { createPresenceClient, PresenceError } from "@/presence/client.ts";
import type { PresenceEvent } from "@/presence/types.ts";

const server = await startPresenceServer({
  org: "acme",
  hostname: "127.0.0.1",
  port: 0,
  verify: async (token) => ({ "t-ada": "ada", "t-bob": "bob" })[token],
});
afterAll(() => server.stop());

test("the client claims, watches, and releases through the presence server", async () => {
  const ada = createPresenceClient(server.url, "t-ada");
  const bob = createPresenceClient(server.url, "t-bob");
  const events: PresenceEvent[] = [];
  const snapshot = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  const stop = bob.watch((event) => {
    events.push(event);
    if (event.type === "snapshot") snapshot.resolve();
    if (event.type === "release") released.resolve();
  });
  await snapshot.promise;

  const record = await ada.put(
    holdInput("acme/app#7", { harness: "claude-code", agent: "claude", note: "x" }, "coding"),
  );
  expect(record).toMatchObject({ login: "ada", task: "acme/app#7", agent: "claude", activity: "coding" });
  const refused = await bob.put(holdInput("acme/app#7", {}, "claimed")).catch((error: unknown) => error);
  expect(refused).toBeInstanceOf(PresenceError);
  expect(String(refused)).toContain("claude via ada");
  expect(await bob.list()).toHaveLength(1);
  await ada.release("acme/app#7");
  await released.promise;
  stop();
  expect(events.map((event) => event.type)).toEqual(["snapshot", "put", "release"]);
});

test("a WebSocket without a member token is refused", async () => {
  const response = await fetch(`${server.url}/v1/events`, { headers: { upgrade: "websocket" } });
  expect(response.status).toBe(401);
});
