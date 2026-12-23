import { describe, expect, test } from "bun:test";
import { CONFIRM_MS, Heartbeat } from "@/host/heartbeat.ts";
import { connectHost } from "@/host/connect.ts";
import { UNCONFIRMED, stopRun } from "@/host/run.ts";
import { PING_TEXT, PONG_TEXT, type RunMessage } from "@/presence/run-wire.ts";
import { PR, hostWorld } from "./fixtures/host-world.ts";

const run: RunMessage = {
  type: "run",
  id: "hr_1",
  task: "acme/app#7",
  harness: "claude-code",
  role: { kind: "reviewer", pullRequest: PR, round: 1, maxRounds: 3 },
  model: "m",
  budgetCents: 1,
  by: "ada",
};
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

describe("a reviewer launches only once the server answered for it (#388)", () => {
  const world = (confirm: (stopped: () => void) => Promise<boolean>, asked: object[] = []) => {
    const running = new Map();
    const stopped = new Map<string, boolean>();
    return hostWorld(
      () => "WBOARD: REVIEW MERGE",
      {},
      undefined,
      () => ({
        running,
        stopped,
        confirm: (status) => (asked.push(status), confirm(() => stopRun("hr_1", running, stopped))),
      }),
    );
  };
  const reported = (w: ReturnType<typeof world>) => w.toServer.map((text) => JSON.parse(text));

  test("it waits, however long the answer takes", async () => {
    const answer = Promise.withResolvers<boolean>();
    const asked: object[] = [];
    const w = world(() => answer.promise, asked);
    w.deliver(run);
    await tick();
    expect(w.launched).toHaveLength(0);
    expect(asked).toEqual([{ type: "status", id: "hr_1", state: "running", preparing: true }]);
    // Every status before the launch says the reviewer has not launched.
    expect(reported(w).every((status) => status.preparing)).toBe(true);
    answer.resolve(true);
    await w.settle();
    expect(w.launched).toHaveLength(1);
    expect(reported(w).at(-1)).not.toHaveProperty("preparing");
  });

  test("a stop that comes before the answer keeps it from launching", async () => {
    const w = world(async (stop) => (stop(), true));
    w.deliver(run);
    await w.settle();
    expect(w.launched).toHaveLength(0);
  });

  test("with no answer at all it ends, saying why, as never launched", async () => {
    const w = world(async () => false);
    w.deliver(run);
    await w.settle();
    expect(w.launched).toHaveLength(0);
    expect(reported(w).at(-1)).toMatchObject({ state: "ended", failed: true, reason: UNCONFIRMED, preparing: true });
  });
});

/** wire is a heartbeat with what it sent and whether it gave the connection up. */
function wire(pingMs = 60_000, confirmMs = CONFIRM_MS) {
  const sent: string[] = [];
  let dead = 0;
  const beat = new Heartbeat(pingMs, confirmMs);
  const start = () =>
    beat.start(
      (text) => void sent.push(text),
      () => void dead++,
    );
  return { beat, sent, start, dead: () => dead };
}
const ASK = '{"type":"ping","confirm":"hr_1"}';

describe("asking the server over the host's socket (#388)", () => {
  test("the status goes first, then a ping the runtime cannot answer on its own", async () => {
    const w = wire();
    const answered = w.beat.confirm("hr_1", "status");
    expect(w.sent).toEqual([]);
    w.start();
    expect(w.sent).toEqual(["status", ASK]);
    expect(ASK).not.toBe(PING_TEXT);
    w.beat.pong();
    expect(await answered).toBe(true);
    w.beat.stop();
  });

  test("a pong of an earlier ping is not taken for the answer", async () => {
    const w = wire(20);
    w.start();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(w.sent).toEqual([PING_TEXT]);
    let answered = false;
    void w.beat.confirm("hr_1", "status").then(() => (answered = true));
    w.beat.pong();
    await tick();
    expect(answered).toBe(false);
    expect(w.sent).toEqual([PING_TEXT, "status", ASK]);
    w.beat.pong();
    await tick();
    expect(answered).toBe(true);
    w.beat.stop();
  });

  test("a dropped connection asks again on the next one", async () => {
    const w = wire();
    w.start();
    const answered = w.beat.confirm("hr_1", "status");
    w.beat.stop();
    w.start();
    expect(w.sent).toEqual(["status", ASK, "status", ASK]);
    w.beat.pong();
    expect(await answered).toBe(true);
    w.beat.stop();
  });

  test("an ask that is never answered drops the connection, and in the end is given up", async () => {
    const w = wire(10, 40);
    w.start();
    expect(await w.beat.confirm("hr_1", "status")).toBe(false);
    expect(w.dead()).toBeGreaterThan(0);
    w.beat.stop();
  });

  test("a connected host's confirm sends its status and resolves on the server's pong", async () => {
    const heard: string[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request, srv) => (srv.upgrade(request) ? undefined : new Response("no", { status: 400 })),
      websocket: {
        message(ws, text) {
          heard.push(String(text));
          if (String(text) === ASK) return void ws.send(PONG_TEXT);
          if (heard.length !== 1) return;
          ws.send('{"type":"registered","id":"r1"}');
          ws.send(JSON.stringify(run));
        },
      },
    });
    const answered = Promise.withResolvers<boolean>();
    const stop = connectHost(
      `http://127.0.0.1:${server.port}`,
      "t",
      { machine: "box", harnesses: ["claude-code"] },
      {
        onRegistered: () => {},
        onStart: () => {},
        onClosed: () => {},
        onRun: (message, _report, confirm) =>
          void confirm({ type: "status", id: message.id, state: "running" }).then(answered.resolve),
      },
    );
    expect(await answered.promise).toBe(true);
    expect(heard.slice(-2)).toEqual(['{"type":"status","id":"hr_1","state":"running"}', ASK]);
    stop();
    void server.stop(true);
  });
});
