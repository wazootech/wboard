import { describe, expect, test } from "bun:test";
import { hostStart } from "@/hosted/host-start.ts";
import type { RunMessage } from "@/presence/run-wire.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { hostSocketMessage } from "@/worker/host-runs-route.ts";
import { hostWorld, PR, TASK } from "./fixtures/host-world.ts";

const PLACE = { login: "ada", machine: "box", harness: "claude-code" };
const MIN = 60_000;

const answer = (run: RunMessage): string =>
  run.role.kind === "writer" ? `Opened it.\nWBOARD: DONE ${PR}` : "nit: fine\nBLOCKERS: 0\nWBOARD: REVIEW MERGE";

/** asleepWorld runs the writer, then puts the host to sleep before its reviewer is sent, and waits the review out. */
async function asleepWorld() {
  const w = hostWorld(answer);
  await hostStart(w.starts, PLACE, TASK);
  await w.settle();
  w.host.asleep = true;
  const sync = async (ms: number) => ((w.now.at += ms), syncOrg(w.deps));
  await sync(1_000); // the reviewer is sent into the half-open socket
  for (let i = 0; i < 4; i++) await sync(2 * MIN);
  return { w, sync };
}

const reviewers = (w: Awaited<ReturnType<typeof asleepWorld>>["w"]) => w.records().filter((r) => r.review);

describe("a host that sleeps through its review (#374)", () => {
  test("the review is restarted once, after the host says hello again, and reaches a verdict", async () => {
    const { w, sync } = await asleepWorld();
    const [first] = reviewers(w);
    expect(first).toMatchObject({ state: "failed", reason: expect.stringContaining("never took") });

    // The socket is still open and half-open: no restart goes into it.
    await sync(MIN);
    expect(reviewers(w)).toHaveLength(1);

    w.now.at += 30 * MIN;
    w.wake();
    await sync(1_000); // the host is back: the restart is sent
    await w.settle();
    await sync(1_000); // its verdict is recorded
    for (let i = 0; i < 3; i++) await sync(1_000);

    const all = reviewers(w);
    expect(all).toHaveLength(2);
    expect(all[1]).toMatchObject({ state: "completed", retryOf: first?.id, review: { round: 1, verdict: "merge" } });
    // The run the host slept through is never launched, and the restart is.
    const launched = w.launched.map(({ run }) => run.id);
    expect(launched).toHaveLength(2);
    expect(launched).not.toContain(first?.nativeId);
  });

  test("a failed restart is not followed by another", async () => {
    const { w, sync } = await asleepWorld();
    w.now.at += 30 * MIN;
    w.wake();
    w.host.asleep = true; // and the host sleeps again before it takes the restart
    await sync(1_000);
    for (let i = 0; i < 4; i++) await sync(2 * MIN);
    w.now.at += 30 * MIN;
    w.wake();
    for (let i = 0; i < 3; i++) await sync(1_000);
    expect(reviewers(w)).toHaveLength(2);
  });

  test("a status for a run the server ended and forgot is answered with a stop", async () => {
    const { w } = await asleepWorld();
    const [failed] = reviewers(w);
    const id = w.toHost.map((t) => JSON.parse(t) as { id?: string; type: string }).find((m) => m.type === "run")?.id;
    expect(failed?.state).toBe("failed");
    expect(w.runs.entry(id ?? "")).toBeUndefined();
    const before = w.toHost.length;
    const socket = w.sockets[0];
    if (!socket || !id) throw new Error("no socket or run");
    hostSocketMessage(socket, JSON.stringify({ type: "status", id: "hr_unknown", state: "running" }), () => w.runs);
    expect(JSON.parse(w.toHost[before] ?? "{}")).toEqual({ type: "stop", id: "hr_unknown" });
  });
});
