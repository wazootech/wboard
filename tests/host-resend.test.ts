import { describe, expect, test } from "bun:test";
import type { ServerWebSocket } from "bun";
import { connectHost } from "@/host/connect.ts";
import { startPresenceServer } from "@/presence/bun-server.ts";
import { PING_TEXT, PONG_TEXT, type HostStatus, type RunMessage } from "@/presence/run-wire.ts";
import type { HubSocket, SocketTag } from "@/worker/hub.ts";
import { HOST_NO_SHOW_MS, HostRuns, NEVER_TAKEN } from "@/worker/host-runs.ts";
import { handleHostRuns, HOST_RUNS_PATH, hostText } from "@/worker/host-runs-route.ts";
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

/** fakeSocket is a host socket that records what it is sent, registered when `registered` is true. */
function fakeSocket(sent: string[], registered = true): HubSocket {
  const runner = { id: "r", login: "ada", machine: "box", harnesses: ["claude-code"] };
  let tag: SocketTag = registered ? { kind: "runner", login: "ada", runner } : { kind: "runner", login: "ada" };
  return {
    send: (text) => void sent.push(text),
    close: () => {},
    tag: () => tag,
    retag: (next) => void (tag = next),
  };
}

/** acceptAny is a hub that registers the socket on its hello, as PresenceHub does. */
const acceptAny = (socket: HubSocket) => () => {
  const runner = { id: "r2", login: "ada", machine: "box", harnesses: ["claude-code"] };
  socket.retag({ kind: "runner", login: "ada", runner });
  socket.send('{"type":"registered","id":"r2"}');
};

describe("the org sends host runs again (#259)", () => {
  test("a run sent to a socket that dropped it is sent again when the host registers again", async () => {
    const runs = new HostRuns(memoryKv());
    const lost: string[] = [];
    const sockets = [fakeSocket(lost)];
    const body = JSON.stringify({ login: "ada", machine: "box", run });
    const sent = await handleHostRuns(new Request(`https://p${HOST_RUNS_PATH}send`, { method: "POST", body }), {
      sockets: () => sockets,
      runs,
    });
    expect(sent.status).toBe(202);
    const fresh: string[] = [];
    const socket = fakeSocket(fresh, false);
    hostText(socket, '{"machine":"box","harnesses":["claude-code"]}', () => runs, acceptAny(socket));
    expect(fresh.map((text) => JSON.parse(text))).toEqual([{ type: "registered", id: "r2" }, run]);
    // Once the host reports, a later registration sends nothing more.
    hostText(
      socket,
      JSON.stringify({ type: "status", id: "hr_1", state: "running" }),
      () => runs,
      () => {},
    );
    const later: string[] = [];
    const again = fakeSocket(later, false);
    hostText(again, "{}", () => runs, acceptAny(again));
    expect(later).toHaveLength(1);
  });

  test("a run with no status is sent once more after 3 minutes and fails after 6", async () => {
    const now = { at: 0 };
    const runs = new HostRuns(memoryKv(), () => now.at);
    const sent: string[] = [];
    const deps = { sockets: () => [fakeSocket(sent)], runs };
    const read = async () =>
      (await (await handleHostRuns(new Request(`https://p${HOST_RUNS_PATH}hr_1`), deps)).json()) as {
        status: { state: string; failed?: boolean; reason?: string };
      };
    runs.sent(run, "box");
    now.at = HOST_NO_SHOW_MS;
    expect((await read()).status.state).toBe("starting");
    expect(sent).toEqual([]);
    now.at = HOST_NO_SHOW_MS + 1;
    expect((await read()).status.state).toBe("starting");
    expect(sent.map((text) => JSON.parse(text))).toEqual([run]);
    now.at = 2 * HOST_NO_SHOW_MS + 1;
    expect((await read()).status.state).toBe("starting");
    now.at = 2 * HOST_NO_SHOW_MS + 2;
    expect((await read()).status).toEqual({ state: "ended", failed: true, reason: NEVER_TAKEN });
    expect(sent).toHaveLength(1);
  });

  test("a run that started keeps the 30-minute rule, and a stopped run is never sent again", () => {
    const now = { at: 0 };
    const runs = new HostRuns(memoryKv(), () => now.at);
    runs.sent(run, "box");
    runs.report("ada", "box", { type: "status", id: "hr_1", state: "running" });
    now.at = 10 * HOST_NO_SHOW_MS;
    expect(runs.due("hr_1")).toBeUndefined();
    expect(runs.read("hr_1", true)?.status.state).toBe("running");
    runs.sent({ ...run, id: "hr_2" }, "box");
    runs.forget("hr_2");
    expect(runs.sendAgain("ada", "box")).toEqual([]);
  });

  test("a ping gets a pong and changes nothing", () => {
    const runs = new HostRuns(memoryKv());
    const sent: string[] = [];
    const socket = fakeSocket(sent, false);
    let hub = 0;
    hostText(
      socket,
      PING_TEXT,
      () => runs,
      () => void hub++,
    );
    hostText(
      socket,
      '{ "type": "ping" }',
      () => runs,
      () => void hub++,
    );
    expect(sent).toEqual([PONG_TEXT, PONG_TEXT]);
    expect(hub).toBe(0);
    expect(socket.tag()).toEqual({ kind: "runner", login: "ada" });
  });
});

/** fakeServer registers any host, sends `run` twice, and answers pings only when `pong` is true. */
function fakeServer(pong: boolean) {
  const heard: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request, srv) => (srv.upgrade(request) ? undefined : new Response("no", { status: 400 })),
    websocket: {
      message(ws: ServerWebSocket<unknown>, text) {
        heard.push(String(text));
        if (String(text) === PING_TEXT) return void (pong && ws.send(PONG_TEXT));
        if (heard.length !== 1) return;
        ws.send('{"type":"registered","id":"r1"}');
        ws.send(JSON.stringify(run));
        ws.send(JSON.stringify(run));
      },
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, heard, stop: () => server.stop(true) };
}

describe("a host (#259)", () => {
  test("runs a repeated run ID once and answers the repeat with its latest status", async () => {
    const server = fakeServer(true);
    const ran: string[] = [];
    const answered = Promise.withResolvers<void>();
    const stop = connectHost(
      server.url,
      "t",
      { machine: "box", harnesses: [] },
      {
        onRegistered: () => {},
        onStart: () => {},
        onClosed: () => {},
        onRun: (message, report) => {
          ran.push(message.id);
          const status: HostStatus = { type: "status", id: message.id, state: "running" };
          report(status);
          queueMicrotask(() => answered.resolve());
        },
      },
    );
    await answered.promise;
    await Bun.sleep(50);
    expect(ran).toEqual(["hr_1"]);
    expect(server.heard.filter((text) => text.includes('"status"'))).toHaveLength(2);
    stop();
    server.stop();
  });

  test("reconnects when a ping goes unanswered, and stays when it is answered", async () => {
    const silent = fakeServer(false);
    const closed = Promise.withResolvers<string>();
    const events = { onRegistered: () => {}, onStart: () => {}, onRun: () => {} };
    const stopSilent = connectHost(
      silent.url,
      "t",
      { machine: "box", harnesses: [] },
      {
        ...events,
        onClosed: closed.resolve,
      },
      20,
    );
    expect(await closed.promise).toBe("no answer to a ping in 0.02s");
    stopSilent();
    silent.stop();
    const verify = async () => "ada";
    const server = startPresenceServer({ org: "acme", hostname: "127.0.0.1", port: 0, verify });
    const drops: string[] = [];
    const stop = connectHost(
      server.url,
      "t",
      { machine: "box", harnesses: [] },
      {
        ...events,
        onClosed: (reason) => void drops.push(reason),
      },
      20,
    );
    await Bun.sleep(200);
    expect(drops).toEqual([]);
    stop();
    server.stop();
  });
});
