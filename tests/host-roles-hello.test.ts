import { expect, test } from "bun:test";
import type { RunnerInfo } from "@/presence/runners.ts";
import { type HubHost, type HubSocket, PresenceHub, type SocketTag } from "@/worker/hub.ts";

const socketFor = (login: string): HubSocket => {
  let tag: SocketTag = { kind: "runner", login };
  return { send() {}, close() {}, tag: () => tag, retag: (next) => void (tag = next) };
};
const hello = JSON.stringify({ machine: "laptop", harnesses: ["claude-code"], runs: ["claude-code"], roles: true });
const hubOn = (sockets: HubSocket[]) => {
  const host: HubHost = {
    sockets: () => sockets,
    accept: () => {
      throw new Error("no upgrade here");
    },
    load: () => [],
    save() {},
    wakeAt() {},
  };
  return new PresenceHub(host, async () => "ada");
};
const roles = async (hub: PresenceHub) => {
  const response = await hub.fetchAs(
    new Request("https://presence.internal/v1/runners", { headers: { authorization: "Bearer t" } }),
    "ada",
  );
  return ((await response.json()) as RunnerInfo[]).map((runner) => runner.roles);
};

test("the hub reads `roles` from a host's hello and keeps it through a wake and a reconnect", async () => {
  const first = socketFor("ada");
  const sockets = [first];
  const hub = hubOn(sockets);
  hub.message(first, hello);
  expect(await roles(hub)).toEqual([true]);
  // The object was evicted: a new hub reads the hosts back from their sockets.
  expect(await roles(hubOn(sockets))).toEqual([true]);
  const second = socketFor("ada");
  sockets.push(second);
  hub.message(second, hello);
  expect(await roles(hub)).toEqual([true]);
});
