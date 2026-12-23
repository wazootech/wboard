import { describe, expect, test } from "bun:test";
import type { RunMessage } from "@/presence/run-wire.ts";
import { hostLinkFor } from "@/worker/host-link.ts";
import { HOST_NO_SHOW_MS, HostRuns } from "@/worker/host-runs.ts";
import { AWAKE_MS } from "@/worker/host-quiet.ts";
import { handleHostRuns, HOST_RUNS_PATH, hostText } from "@/worker/host-runs-route.ts";
import type { HubSocket, SocketTag } from "@/worker/hub.ts";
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
const STOP = { type: "stop", id: "hr_1" };

/** world is one run sent to a host that can go away and say hello again. */
function world(now = { at: 0 }) {
  const runs = new HostRuns(memoryKv(), () => now.at);
  const sent: unknown[] = [];
  const socketOf = (registered = true): HubSocket => {
    let tag: SocketTag = registered
      ? { kind: "runner", login: "ada", runner: { id: "r", login: "ada", machine: "box", harnesses: [] } }
      : { kind: "runner", login: "ada" };
    return {
      send: (text) => void sent.push(JSON.parse(text)),
      close: () => {},
      tag: () => tag,
      retag: (next) => void (tag = next),
    };
  };
  const sockets: HubSocket[] = [];
  runs.sent(run, "box");
  const deps = { sockets: () => sockets, runs };
  const stop = async () =>
    (await handleHostRuns(new Request(`https://p${HOST_RUNS_PATH}hr_1/stop`, { method: "POST" }), deps)).status;
  /** hello connects the host and registers it, as the hub does, and gives the socket. */
  const hello = () => {
    const socket = socketOf(false);
    const accept = () =>
      socket.retag({
        kind: "runner",
        login: "ada",
        runner: { id: "r2", login: "ada", machine: "box", harnesses: [] },
      });
    hostText(socket, "{}", () => runs, accept);
    sockets.splice(0, sockets.length, socket);
    return socket;
  };
  const says = (state: string) =>
    hostText(
      socketOf(),
      JSON.stringify({ type: "status", id: "hr_1", state }),
      () => runs,
      () => {},
    );
  return { runs, sent, stop, hello, says, sockets, socketOf, deps };
}

describe("a stop for a host that is away is delivered later (#285)", () => {
  test("it is refused, then sent at each hello and status until the host confirms", async () => {
    const w = world();
    w.says("running");
    expect(await w.stop()).toBe(409);
    w.hello();
    w.hello();
    expect(w.sent).toEqual([STOP, STOP]);
    w.says("running");
    expect(w.sent).toEqual([STOP, STOP, STOP]);
    expect(await w.stop()).toBe(204);
    w.says("ended");
    w.hello();
    expect(w.sent).toHaveLength(4);
    expect(await w.stop()).toBe(204);
    expect(w.runs.entry("hr_1")).toBeUndefined();
  });

  test("a run its host never reported on is refused too, and stopped rather than run at the next hello", async () => {
    const w = world();
    expect(await w.stop()).toBe(409);
    w.hello();
    expect(w.sent).toEqual([STOP]);
  });

  test("the Worker's link reads the refusal as a failed stop", async () => {
    const w = world();
    const deps = { sockets: () => w.sockets, runs: w.runs };
    const link = hostLinkFor("acme", { fetch: (request: Request) => handleHostRuns(request, deps) });
    await expect(link.stop("hr_1")).rejects.toThrow("is offline");
  });

  test("a connected host is sent the stop at once, and again while it still reports", async () => {
    const w = world();
    w.hello();
    w.says("running");
    w.sent.length = 0;
    expect(await w.stop()).toBe(204);
    w.says("running");
    expect(w.sent).toEqual([STOP, STOP]);
  });

  test("a run already over needs no confirmation", async () => {
    const w = world();
    w.says("ended");
    expect(await w.stop()).toBe(204);
    w.hello();
    expect(w.sent).toEqual([]);
  });

  test("a run given up as never taken is no longer waited for", async () => {
    const now = { at: 0 };
    const w = world(now);
    now.at = HOST_NO_SHOW_MS + 1;
    w.runs.due("hr_1");
    expect(await w.stop()).toBe(409);
    now.at = 3 * HOST_NO_SHOW_MS;
    expect(w.runs.giveUp("hr_1")).toBe(true);
    expect(w.runs.stops("ada", "box")).toEqual([]);
  });
});

describe("a sleeping computer's socket stays open (#537)", () => {
  test("its stop is not called done, and on a new connection it goes before a new run", async () => {
    const now = { at: 0 };
    const w = world(now);
    const socket = w.hello();
    socket.pingedAt = () => 0;
    w.says("running");
    now.at = AWAKE_MS + 1;
    await expect(
      hostLinkFor("acme", {
        fetch: (request) => handleHostRuns(request, w.deps),
      }).stop("hr_1"),
    ).rejects.toThrow("has not confirmed the stop");
    w.runs.sent({ ...run, id: "hr_2" }, "box");
    w.sent.length = 0;
    w.hello();
    expect(w.sent).toEqual([STOP, { ...run, id: "hr_2" }]);
  });
});
