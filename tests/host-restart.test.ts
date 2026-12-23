import { describe, expect, test } from "bun:test";
import type { DurableObjectState } from "@cloudflare/workers-types";
import type { ServerWebSocket } from "bun";
import { connectHost, type HostEvents } from "@/host/connect.ts";
import { OpenRuns, openRuns } from "@/host/open-runs.ts";
import { type HostStatus, LOST, type RunMessage } from "@/presence/run-wire.ts";
import type { HubSocket, SocketTag } from "@/worker/hub.ts";
import { AWAKE_MS, LOOK_GAP_MS, QUIET_GRACE_MS } from "@/worker/host-quiet.ts";
import { HOST_SILENT_MS, HostRuns, WENT_QUIET } from "@/worker/host-runs.ts";
import { handleHostRuns, HOST_RUNS_PATH, hostText } from "@/worker/host-runs-route.ts";
import { hostSockets } from "@/worker/presence-host.ts";
import { memoryKv } from "./fixtures/memory-kv.ts";

const run: RunMessage = {
  type: "run",
  id: "hr_1",
  task: "acme/app#7",
  harness: "claude-code",
  role: { kind: "writer" },
  model: "claude-sonnet-5-5",
  budgetCents: 500,
  by: "ada",
};
const usage = { inputTokens: 1, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0, activeSeconds: 3, cents: 0 };
const MINUTE = 60_000;

/** world is one running run on a connected host, with a clock and the last time the runtime answered its ping. */
function world() {
  const now = { at: 0, pinged: 0 };
  const runs = new HostRuns(memoryKv(), () => now.at);
  const sent: unknown[] = [];
  const runner = { id: "r", login: "ada", machine: "box", harnesses: [] };
  let tag: SocketTag = { kind: "runner", login: "ada", runner, registeredAt: 0 };
  const socket: HubSocket = {
    send: (text) => void sent.push(JSON.parse(text)),
    close: () => {},
    tag: () => tag,
    retag: (next) => void (tag = next),
    pingedAt: () => now.pinged,
  };
  const says = (state: HostStatus["state"]) =>
    hostText(
      socket,
      JSON.stringify({ type: "status", id: "hr_1", state, usage }),
      () => runs,
      () => {},
      () => now.at,
    );
  const read = async () => {
    const request = new Request(`https://p${HOST_RUNS_PATH}hr_1`);
    const response = await handleHostRuns(request, { sockets: () => [socket], runs });
    return (await response.json()) as { status: { state: string; reason?: string }; usage?: unknown };
  };
  /** pass moves the clock a minute at a time, reading as the cron does, with the host awake or asleep. */
  const pass = async (minutes: number, awake = true) => {
    for (let i = 0; i < minutes; i++) {
      now.at += MINUTE;
      if (awake) now.pinged = now.at;
      await read();
    }
    return (await read()).status;
  };
  runs.sent(run, "box");
  says("running");
  return { now, runs, sent, says, read, pass };
}

const minutesTo = (ms: number) => ms / MINUTE;

describe("a connected host's silent run (#536)", () => {
  test("ends failed after 30 silent minutes, keeps its usage, and a late status changes nothing", async () => {
    const { sent, says, read, pass } = world();
    expect((await pass(minutesTo(HOST_SILENT_MS))).state).toBe("running");
    expect(await pass(minutesTo(QUIET_GRACE_MS))).toMatchObject({ state: "running" });
    expect(await pass(1)).toEqual({ state: "ended", failed: true, reason: WENT_QUIET } as never);
    expect((await read()).usage).toEqual(usage);
    expect(sent).toContainEqual({ type: "stop", id: "hr_1" });
    sent.length = 0;
    says("running");
    expect(sent).toEqual([{ type: "stop", id: "hr_1" }]);
    expect((await read()).status.reason).toBe(WENT_QUIET);
  });

  test("leaves a run that ended as it ended, however long ago", async () => {
    const { runs, says, pass } = world();
    says("ended");
    expect(await pass(minutesTo(HOST_SILENT_MS + QUIET_GRACE_MS) + 5)).toEqual({ state: "ended" } as never);
    expect(runs.quieted("hr_1", Number.MAX_SAFE_INTEGER)).toBe(false);
  });

  test("never ends a run that reports, however long it runs", async () => {
    const { says, pass } = world();
    for (let i = 0; i < 30; i++) {
      says("running");
      expect((await pass(5)).state).toBe("running");
    }
  });

  test("never ends a run whose computer slept, and gives it time to report after the wake", async () => {
    const { says, pass } = world();
    // Asleep for ten hours with its socket still open, then awake: nothing yet from the run.
    expect((await pass(600, false)).state).toBe("running");
    expect((await pass(minutesTo(QUIET_GRACE_MS))).state).toBe("running");
    says("running");
    expect((await pass(minutesTo(HOST_SILENT_MS))).state).toBe("running");
  });

  test("starts the watch over after the host is not seen awake, or nobody read it", async () => {
    const { now, pass } = world();
    await pass(minutesTo(HOST_SILENT_MS) + 8);
    await pass(minutesTo(AWAKE_MS) + 2, false);
    expect((await pass(minutesTo(QUIET_GRACE_MS))).state).toBe("running");
    now.at += LOOK_GAP_MS + 1;
    expect((await pass(minutesTo(QUIET_GRACE_MS))).state).toBe("running");
    expect((await pass(1)).state).toBe("ended");
  });

  test("the Durable Object's sockets say when the runtime answered their ping", () => {
    const ctx = {
      getWebSockets: () => [{}],
      getWebSocketAutoResponseTimestamp: () => new Date(5),
    } as unknown as DurableObjectState;
    expect(hostSockets(ctx)[0]?.pingedAt?.()).toBe(5);
  });
});

/** memoryFile is an open-runs file kept in memory. */
function memoryFile() {
  let saved: string[] = [];
  return { load: () => saved, save: (entries: string[]) => void (saved = entries) };
}

/** server registers any host, sends it `send`, and hands its statuses to `runs`. */
function server(runs: HostRuns, send?: RunMessage) {
  let tag: SocketTag = { kind: "runner", login: "ada" };
  const served = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request, srv) => (srv.upgrade(request) ? undefined : new Response("no", { status: 400 })),
    websocket: {
      message(ws: ServerWebSocket<unknown>, text) {
        const socket: HubSocket = {
          send: (out) => void ws.send(out),
          close: () => {},
          tag: () => tag,
          retag: (next) => void (tag = next),
        };
        hostText(
          socket,
          String(text),
          () => runs,
          () => {
            const runner = { id: "r", login: "ada", machine: "box", harnesses: [] };
            socket.retag({ kind: "runner", login: "ada", runner });
            ws.send('{"type":"registered","id":"r"}');
            if (send) ws.send(JSON.stringify(send));
          },
        );
      },
    },
  });
  return { url: `http://127.0.0.1:${served.port}`, stop: () => served.stop(true) };
}

/** host connects a host that keeps `open`, until `done` says so. */
async function host(url: string, open: OpenRuns, done: () => boolean, onRun?: HostEvents["onRun"]) {
  const events = { onRegistered: () => {}, onStart: () => {}, onClosed: () => {}, ...(onRun && { onRun }) };
  const stop = connectHost(url, "t", { machine: "box", harnesses: [] }, events, { open });
  while (!done()) await Bun.sleep(5);
  stop();
}

describe("a restarted host (#536)", () => {
  test("says at once that the run it had is lost, and the server ends it", async () => {
    const runs = new HostRuns(memoryKv());
    runs.sent(run, "box");
    const file = memoryFile();
    const first = server(runs, run);
    await host(
      first.url,
      new OpenRuns(file, 1),
      () => runs.read("hr_1", true)?.status.state === "running",
      (_, report) => report({ type: "status", id: "hr_1", state: "running" }),
    );
    first.stop();
    const second = server(runs);
    await host(second.url, new OpenRuns(file, 2, () => false), () => file.load().length === 0);
    while (runs.read("hr_1", true)?.status.state !== "ended") await Bun.sleep(5);
    expect(runs.read("hr_1", true)?.status).toEqual({ state: "ended", failed: true, reason: LOST });
    second.stop();
  });

  test("never speaks for a host that still runs, and forgets a run whose end was sent", () => {
    const file = memoryFile();
    new OpenRuns(file, 1).add("hr_1");
    expect(new OpenRuns(file, 2, () => true).lost()).toEqual([]);
    expect(new OpenRuns(file, 2, () => false).lost()).toEqual(["hr_1"]);
    // Still this host's until the end is sent, so another restart says it again.
    expect(new OpenRuns(file, 3, () => false).lost()).toEqual(["hr_1"]);
    new OpenRuns(file, 3).drop("hr_1");
    expect(file.load()).toEqual([]);
  });

  test("takes a run kept under its own process ID as an earlier process's", () => {
    const file = memoryFile();
    new OpenRuns(file, 7).add("hr_1");
    expect(new OpenRuns(file, 7, () => true).lost()).toEqual(["hr_1"]);
  });

  test("claims nothing where an agent may outlive its host", () => {
    expect(openRuns("linux")).toBeUndefined();
    expect(openRuns("darwin")).toBeUndefined();
    expect(openRuns("win32")).toBeDefined();
  });
});
