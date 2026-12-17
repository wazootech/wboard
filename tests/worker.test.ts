import { expect, test } from "bun:test";
import { LEASE_MS, type PresenceRecord } from "@/presence/types.ts";
import { type HubHost, type HubSocket, PresenceHub, type SocketTag } from "@/worker/hub.ts";
import { ORG_HEADER, parseOrgs, ROOT_NOTE, routeToOrg } from "@/worker/route.ts";

/** FakeSocket records what a hub sends and keeps its tag, as a hibernating WebSocket's attachment would. */
class FakeSocket implements HubSocket {
  sent: string[] = [];
  closed?: string;
  constructor(private stored?: SocketTag) {}
  send(text: string) {
    this.sent.push(text);
  }
  close(_code: number, reason: string) {
    this.closed = reason;
  }
  tag() {
    return this.stored;
  }
  retag(tag: SocketTag) {
    this.stored = tag;
  }
}

/** FakeHost stands in for a Durable Object's sockets, storage, and alarm, and outlives any one hub. */
class FakeHost implements HubHost {
  open: FakeSocket[] = [];
  saved: PresenceRecord[] = [];
  alarmAt?: number;
  endings: [string, string][] = [];
  sockets() {
    return this.open;
  }
  accept(tag: SocketTag) {
    const socket = new FakeSocket(tag);
    this.open.push(socket);
    return { socket, response: new Response(null, { status: 200, headers: { "x-upgraded": "1" } }) };
  }
  load() {
    return this.saved;
  }
  save(records: PresenceRecord[]) {
    this.saved = records;
  }
  wakeAt(time: number | undefined) {
    this.alarmAt = time;
  }
  ended(task: string, by: string) {
    this.endings.push([task, by]);
  }
}

const verify = async (token: string) => ({ "t-ada": "ada", "t-bob": "bob" })[token];
const call = (path: string, token: string, init: RequestInit = {}) =>
  new Request(`https://presence.test${path}`, {
    ...init,
    headers: { authorization: `bearer ${token}`, ...init.headers },
  });
const upgrade = (path: string, token: string) => call(path, token, { headers: { upgrade: "websocket" } });
const claim = () => JSON.stringify({ session: "s1", harness: "codex", note: "x" });

test("a watcher gets a snapshot, then every put and release", async () => {
  let now = 1_000;
  const host = new FakeHost();
  const hub = new PresenceHub(host, verify, () => now);
  const response = await hub.fetch(upgrade("/v1/events", "t-bob"));
  expect(response.headers.get("x-upgraded")).toBe("1");
  const watcher = host.open[0]!;
  expect(JSON.parse(watcher.sent[0]!)).toEqual({ type: "snapshot", records: [] });

  const put = await hub.fetch(call("/v1/presence/acme/app/7", "t-ada", { method: "PUT", body: claim() }));
  expect(put.status).toBe(200);
  expect(host.saved.map((record) => record.task)).toEqual(["acme/app#7"]);
  expect(host.alarmAt).toBe(1_000 + LEASE_MS);

  now = 2_000;
  const gone = await hub.fetch(call("/v1/presence/acme/app/7", "t-ada", { method: "DELETE" }));
  expect(gone.status).toBe(204);
  expect(host.endings).toEqual([["acme/app#7", "release"]]);
  expect(host.saved).toEqual([]);
  expect(host.alarmAt).toBeUndefined();
  expect(watcher.sent.slice(1).map((text) => JSON.parse(text).type)).toEqual(["put", "release"]);
});

test("records and runners survive the hub leaving memory", async () => {
  const host = new FakeHost();
  const first = new PresenceHub(host, verify);
  await first.fetch(upgrade("/v1/runner", "t-ada"));
  const runner = host.open[0]!;
  first.message(runner, JSON.stringify({ machine: "laptop", harnesses: ["codex"] }));
  const id = JSON.parse(runner.sent[0]!).id as string;
  expect(id).toStartWith("r-");
  await first.fetch(call("/v1/presence/acme/app/7", "t-ada", { method: "PUT", body: claim() }));

  const second = new PresenceHub(host, verify);
  const list = await second.fetch(call("/v1/presence", "t-bob"));
  expect(((await list.json()) as PresenceRecord[]).map((record) => record.task)).toEqual(["acme/app#7"]);
  const runners = await second.fetch(call("/v1/runners", "t-ada"));
  expect(await runners.json()).toEqual([{ id, login: "ada", machine: "laptop", harnesses: ["codex"] }]);
  const start = JSON.stringify({ runner: id, task: "acme/app#8", harness: "codex" });
  expect((await second.fetch(call("/v1/start", "t-ada", { method: "POST", body: start }))).status).toBe(202);
  expect(JSON.parse(runner.sent.at(-1)!)).toEqual({ type: "start", task: "acme/app#8", harness: "codex", by: "ada" });

  second.close(runner);
  expect(await (await second.fetch(call("/v1/runners", "t-ada"))).json()).toEqual([]);
});

test("a runner's later messages are ignored, and a bad hello closes it", async () => {
  const host = new FakeHost();
  const hub = new PresenceHub(host, verify);
  await hub.fetch(upgrade("/v1/runner", "t-ada"));
  hub.message(host.open[0]!, "not json");
  expect(host.open[0]!.closed).toBe("expected a JSON hello");
  await hub.fetch(upgrade("/v1/runner", "t-ada"));
  hub.message(host.open[1]!, JSON.stringify({ machine: "!", harnesses: [] }));
  expect(host.open[1]!.closed).toBe("malformed hello");
  await hub.fetch(upgrade("/v1/events", "t-bob"));
  hub.message(host.open[2]!, JSON.stringify({ machine: "laptop", harnesses: [] }));
  expect(host.open[2]!.sent).toHaveLength(1);
});

test("sockets need a member token and an upgrade", async () => {
  const hub = new PresenceHub(new FakeHost(), verify);
  expect((await hub.fetch(upgrade("/v1/events", "t-eve"))).status).toBe(401);
  expect((await hub.fetch(call("/v1/events", "t-ada"))).status).toBe(426);
});

test("the alarm releases lapsed leases and tells watchers", async () => {
  let now = 0;
  const host = new FakeHost();
  const hub = new PresenceHub(host, verify, () => now);
  await hub.fetch(call("/v1/presence/acme/app/7", "t-ada", { method: "PUT", body: claim() }));
  await hub.fetch(upgrade("/v1/events", "t-bob"));
  now = LEASE_MS + 1;
  hub.alarm();
  expect(JSON.parse(host.open[0]!.sent.at(-1)!)).toEqual({ type: "release", task: "acme/app#7" });
  expect(host.saved).toEqual([]);
  expect(host.alarmAt).toBeUndefined();
  expect(host.endings).toEqual([["acme/app#7", "lease-expiry"]]);
});

test("an ending that throws leaves the lapse saved and is retried at the next alarm", async () => {
  let now = 0;
  const host = new FakeHost();
  const hub = new PresenceHub(host, verify, () => now);
  await hub.fetch(call("/v1/presence/acme/app/7", "t-ada", { method: "PUT", body: claim() }));
  const end = host.ended.bind(host);
  host.ended = () => {
    throw new Error("the log refused");
  };
  now = LEASE_MS + 1;
  hub.alarm();
  expect(host.saved).toEqual([]);
  expect(host.alarmAt).toBeGreaterThan(now);
  host.ended = end;
  now = host.alarmAt!;
  hub.alarm();
  expect(host.endings).toEqual([["acme/app#7", "lease-expiry"]]);
  expect(host.alarmAt).toBeUndefined();
});

test("the Worker routes /<org>/... to that org's hub with the org in a trusted header", async () => {
  const orgs = parseOrgs(" Acme, wazootech ,");
  expect([...orgs]).toEqual(["acme", "wazootech"]);
  const seen: [string, string, string | null][] = [];
  const forward = async (org: string, request: Request) => {
    seen.push([org, new URL(request.url).pathname, request.headers.get(ORG_HEADER)]);
    return new Response("forwarded");
  };
  const spoofed = { headers: { [ORG_HEADER]: "other" } };
  expect(await (await routeToOrg(new Request("https://h/ACME/v1/presence", spoofed), orgs, forward)).text()).toBe(
    "forwarded",
  );
  expect(seen).toEqual([["acme", "/v1/presence", "acme"]]);
  expect((await routeToOrg(new Request("https://h/other/v1/presence"), orgs, forward)).status).toBe(404);
  expect((await routeToOrg(new Request("https://h/v1/presence"), orgs, forward)).status).toBe(404);
  expect(await (await routeToOrg(new Request("https://h/healthz"), orgs, forward)).text()).toBe("ok");
  expect(await (await routeToOrg(new Request("https://h/"), orgs, forward)).text()).toBe(ROOT_NOTE);
});

test("the Worker renews and releases only a lease its own session holds", async () => {
  const host = new FakeHost();
  const hub = new PresenceHub(host, verify, () => 1_000);
  await hub.fetch(call("/v1/presence/acme/app/7", "t-ada", { method: "PUT", body: claim() }));
  expect(hub.renewHeld("acme/app#7", "someone-else")).toBe(false);
  expect(hub.releaseHeld("acme/app#7", "someone-else")).toBe(false);
  expect(hub.renewHeld("acme/app#7", "s1")).toBe(true);
  expect(hub.releaseHeld("acme/app#7", "s1")).toBe(true);
  expect(host.endings).toEqual([["acme/app#7", "release"]]);
  expect(hub.renewHeld("acme/app#7", "s1")).toBe(false);
});
