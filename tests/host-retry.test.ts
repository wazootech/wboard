import { describe, expect, test } from "bun:test";
import { githubSource } from "@/github/review-source.ts";
import { hostStart } from "@/hosted/host-start.ts";
import { parseRun, PING_TEXT, type RunMessage } from "@/presence/run-wire.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { hostText } from "@/worker/host-runs-route.ts";
import type { HubSocket } from "@/worker/hub.ts";
import { fakeGitHub } from "./fixtures/fake-github.ts";
import { hostWorld, PR, TASK } from "./fixtures/host-world.ts";

const PLACE = { login: "ada", machine: "box", harness: "claude-code" };
const MIN = 60_000;

const answer = (run: RunMessage): string =>
  run.role.kind === "writer" ? `Opened it.\nWBOARD: DONE ${PR}` : "nit: fine\nBLOCKERS: 0\nWBOARD: REVIEW MERGE";

type World = ReturnType<typeof hostWorld>;
const reviewers = (w: World) => w.records().filter((r) => r.review);
const timeout = () => Object.assign(new Error("The operation timed out."), { name: "TimeoutError" });

/** flaky wraps a fetcher so its first `failures` calls time out. */
const flaky = (failures: number): typeof fetch => {
  const real = fakeGitHub().fetcher;
  let calls = 0;
  return ((...args: Parameters<typeof fetch>) =>
    ++calls <= failures ? Promise.reject(timeout()) : real(String(args[0]), args[1] as never)) as typeof fetch;
};

/** start runs the writer to its done link; `sync` moves the clock and syncs the org. */
async function start(extra?: Parameters<typeof hostWorld>[3]) {
  const w = hostWorld(answer, {}, undefined, extra);
  await hostStart(w.starts, PLACE, TASK);
  await w.settle();
  const sync = async (ms: number) => ((w.now.at += ms), syncOrg(w.deps));
  /** finish syncs until the restarted review has its verdict. */
  const finish = async () => {
    await sync(1_000);
    await w.settle();
    for (let i = 0; i < 3; i++) await sync(1_000);
  };
  const ping = (socket: HubSocket) =>
    hostText(
      socket,
      PING_TEXT,
      () => w.runs,
      () => {},
      () => w.now.at,
    );
  return { w, sync, finish, ping };
}

/** sleep puts the host to sleep before its reviewer is sent, and waits the review out. */
async function sleepThrough(extra?: Parameters<typeof hostWorld>[3]) {
  const s = await start(extra);
  s.w.host.asleep = true;
  await s.sync(1_000);
  for (let i = 0; i < 4; i++) await s.sync(2 * MIN);
  return s;
}

describe("a host that comes back without a new hello (#374)", () => {
  test("a ping after the failure counts as the host being back", async () => {
    const { w, sync, finish, ping } = await sleepThrough();
    w.now.at += 30 * MIN;
    w.host.asleep = false; // the old socket survived the sleep: no hello
    await sync(1_000);
    expect(reviewers(w)).toHaveLength(1);
    ping(w.sockets[0] as HubSocket);
    await finish();
    expect(reviewers(w)).toHaveLength(2);
    expect(reviewers(w)[1]).toMatchObject({ state: "completed", review: { verdict: "merge" } });
  });

  test("a review refused because the host was not connected is restarted once it is", async () => {
    const { w, sync, finish, ping } = await start();
    const socket = w.sockets[0] as HubSocket;
    w.sockets.length = 0;
    await sync(1_000);
    expect(reviewers(w)[0]).toMatchObject({ state: "failed", reason: expect.stringContaining("not connected") });
    await sync(MIN);
    expect(reviewers(w)).toHaveLength(1);
    w.sockets.push(socket);
    w.now.at += MIN;
    ping(socket);
    await finish();
    expect(reviewers(w)).toHaveLength(2);
    expect(reviewers(w)[1]).toMatchObject({ state: "completed", review: { verdict: "merge" } });
  });
});

describe("a host that gets a run the server ended (#374)", () => {
  test("does not launch it, and logs one line", async () => {
    const lines: string[] = [];
    const { w } = await sleepThrough(() => ({ log: (line) => void lines.push(line) }));
    const late = w.toHost.map((t) => parseRun(t)).find((r) => r?.role.kind === "reviewer");
    if (!late) throw new Error("no review was sent");
    expect(reviewers(w)[0]?.state).toBe("failed");
    w.host.asleep = false;
    w.deliver(late);
    await w.settle();
    expect(w.launched.map(({ run }) => run.id)).not.toContain(late.id);
    expect(lines.filter((line) => line.includes("not launching"))).toHaveLength(1);
  });
});

describe("a host that cannot read a review's material (#374)", () => {
  test("one timeout is retried, and the review runs", async () => {
    const lines: string[] = [];
    const source = githubSource({ fetch: flaky(1) });
    const { w, finish } = await start(() => ({ source, log: (line) => void lines.push(line) }));
    await finish();
    expect(reviewers(w)[0]).toMatchObject({ state: "completed" });
    expect(lines.filter((line) => line.includes("trying again"))).toHaveLength(1);
  });

  test("three timeouts fail the run with the timeout as the reason", async () => {
    const source = githubSource({ fetch: flaky(99) });
    const { w, finish } = await start(() => ({ source }));
    await finish();
    expect(reviewers(w)[0]).toMatchObject({ state: "failed", reason: expect.stringContaining("timed out") });
  });
});
