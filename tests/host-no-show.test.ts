import { describe, expect, test } from "bun:test";
import { githubSource } from "@/github/review-source.ts";
import { parseStatus, type RunMessage } from "@/presence/run-wire.ts";
import type { HubSocket } from "@/worker/hub.ts";
import type { SyncDeps } from "@/worker/cloud-sync.ts";
import { HostRuns, isNoShow, NEVER_TAKEN, PREPARE_SILENT_MS, STALLED } from "@/worker/host-runs.ts";
import { hostSocketMessage } from "@/worker/host-runs-route.ts";
import { sweepMissedReviews } from "@/worker/review-sweep.ts";
import { PR, hostWorld } from "./fixtures/host-world.ts";
import { memoryKv } from "./fixtures/memory-kv.ts";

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

/** taken is the org's runs after its host reported the reviewer once. */
function taken(preparing: boolean) {
  const now = { at: 0 };
  const runs = new HostRuns(memoryKv(), () => now.at);
  runs.sent(run, "box");
  const status = { type: "status", id: "hr_1", state: "running" as const, ...(preparing && { preparing }) };
  runs.report("ada", "box", parseStatus(JSON.stringify(status))!);
  return { now, runs };
}

describe("a reviewer that only said it was preparing (#388)", () => {
  test("gone quiet, it counts as never taken, and its host is told to stop it", () => {
    const { now, runs } = taken(true);
    now.at = PREPARE_SILENT_MS;
    expect(runs.read("hr_1", true)?.status).toEqual({ state: "running" });
    expect(runs.giveUp("hr_1")).toBe(false);
    now.at += 1;
    expect(runs.read("hr_1", true)?.status).toEqual({ state: "ended", failed: true, reason: STALLED });
    expect(isNoShow(STALLED)).toBe(true);
    expect(runs.giveUp("hr_1")).toBe(true);
  });

  test("a launched reviewer, or an older host's, keeps the longer rule", () => {
    const { now, runs } = taken(false);
    now.at = PREPARE_SILENT_MS + 1;
    expect(runs.read("hr_1", true)?.status).toEqual({ state: "running" });
  });

  test("ended before it launched, it counts as never taken; a failed read of its material does not", async () => {
    const { runs } = taken(true);
    runs.report("ada", "box", { type: "status", id: "hr_1", state: "ended", reason: "no", preparing: true });
    expect(runs.read("hr_1", true)?.status.reason).toBe(`no: ${NEVER_TAKEN}`);

    let reads = 0;
    const gone = (async () => (reads++, new Response("{}", { status: 404 }))) as unknown as typeof fetch;
    const w = hostWorld(
      () => "",
      {},
      undefined,
      () => ({ source: githubSource({ fetch: gone }) }),
    );
    w.deliver(run);
    await w.settle();
    const last = JSON.parse(w.toServer.at(-1)!);
    expect(last).toMatchObject({ state: "ended", failed: true, reason: expect.stringContaining("404") });
    expect(last).not.toHaveProperty("preparing");
    // One try: a 404 is not read again.
    expect(reads).toBe(1);
    expect(w.launched).toHaveLength(0);
  });

  test("stopped while its host was away, a later status is answered with a stop", () => {
    const { runs } = taken(true);
    runs.forget("hr_1");
    const sent: string[] = [];
    const tag = { kind: "runner", login: "ada", runner: { id: "r", login: "ada", machine: "box", harnesses: [] } };
    const socket = { send: (text: string) => void sent.push(text), tag: () => tag } as unknown as HubSocket;
    hostSocketMessage(socket, JSON.stringify({ type: "status", id: "hr_1", state: "running" }), () => runs);
    expect(sent.map((text) => JSON.parse(text))).toEqual([{ type: "stop", id: "hr_1" }]);
  });
});

test("only wboard's own refusal of a send counts as never taken (#388)", () => {
  expect(isNoShow("the host box is not connected")).toBe(true);
  expect(isNoShow("the review did not start: the host box.local is not connected")).toBe(true);
  expect(isNoShow("the review did not start: the database is not connected")).toBe(false);
  expect(isNoShow("claude-code said: the host box is not connected, so it stopped")).toBe(false);
});

test("a host check that throws does not hold up the other reviews (#388)", async () => {
  const writer = (id: string) => ({ id, task: `o/r#${id}`, adapter: "host", done: PR.replace("acme/app", "o/r") });
  const lost = (writerId: string) => ({
    id: `l${writerId}`,
    state: "failed",
    startedAt: 1,
    reason: NEVER_TAKEN,
    review: { writer: writerId, pullRequest: PR.replace("acme/app", "o/r"), round: 1 },
  });
  const asked: number[] = [];
  const deps = {
    review: {},
    adapter: {
      id: "host",
      reachable: async () => {
        asked.push(1);
        if (asked.length === 1) throw new Error("unreachable");
        return false;
      },
    },
    internal: {
      unreviewed: async () => [writer("1"), writer("2")],
      forTask: async (_task: string, id: string) => [lost(id)],
    },
  } as unknown as SyncDeps;
  const warn = console.warn;
  console.warn = () => {};
  try {
    await sweepMissedReviews(deps);
  } finally {
    console.warn = warn;
  }
  expect(asked).toHaveLength(2);
});
