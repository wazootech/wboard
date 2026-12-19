import { expect, test } from "bun:test";
import type { StartSpec } from "@/backend/contract.ts";
import { startFixer } from "@/backend/review-policy/fixer.ts";
import { startReview } from "@/backend/review-policy/reviewer.ts";
import type { DelegationId } from "@/core/delegation/types.ts";
import type { SessionRecord } from "@/core/session.ts";
import { cloudStart } from "@/hosted/cloud-start.ts";
import { type HostStartDeps, hostStart } from "@/hosted/host-start.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
import type { SyncDeps } from "@/worker/cloud-sync.ts";
import type { Internal } from "@/worker/internal.ts";
import { ADA } from "./fixtures/delegation-fixture.ts";
import { FakeAdapter } from "./fixtures/fake-adapter.ts";
import { PR, TASK as REVIEW_TASK, world as reviewWorld } from "./fixtures/review-world.ts";
import { startWorld } from "./fixtures/start-world.ts";

const TASK = "acme/app#7";
const RETRACTED = { state: "stopped", endedBy: "stop", reason: "retraction" } as const;

/** retractWhileStarting makes the adapter end the run's record while `start` is pending, as a retraction would. */
function retractWhileStarting(adapter: FakeAdapter, end: () => void): string[] {
  const stops: string[] = [];
  const start = adapter.start.bind(adapter);
  adapter.start = async (spec: StartSpec) => {
    const started = await start(spec);
    end();
    return started;
  };
  const stop = adapter.stop.bind(adapter);
  adapter.stop = async (id: string) => {
    stops.push(id);
    await stop(id);
  };
  return stops;
}

test("a cloud Start that finishes after its retraction is stopped, holds no lease and opens no spend line", async () => {
  const { deps, store } = startWorld();
  const leases: string[] = [];
  deps.presence.put = (async (input: { session: string }) => void leases.push(input.session)) as never;
  const lines: unknown[] = [];
  deps.internal.recordSpend = async (line) => void lines.push(line);
  const stops = retractWhileStarting(deps.adapter as FakeAdapter, () => {
    for (const run of store.live()) store.update(run.id, { move: RETRACTED });
  });
  await cloudStart(deps, TASK, "claude-sonnet-5-5");
  expect(stops).toHaveLength(1);
  expect(lines).toEqual([]);
  expect(leases).toHaveLength(1);
});

test("a host Start that finishes after its retraction is stopped and opens no spend line", async () => {
  const { deps, store } = startWorld();
  const adapter = new FakeAdapter();
  const lines: unknown[] = [];
  deps.internal.recordSpend = async (line) => void lines.push(line);
  const stops = retractWhileStarting(adapter, () => {
    for (const run of store.live()) store.update(run.id, { move: RETRACTED });
  });
  const hosts: HostStartDeps = { ...deps, adapter };
  await hostStart(hosts, { login: "ada", machine: "box", harness: "claude-code" }, TASK);
  expect(stops).toHaveLength(1);
  expect(lines).toEqual([]);
});

test("a reviewer that starts after its retraction is stopped and leaves no spend line open", async () => {
  const w = reviewWorld();
  w.finish();
  const stops = retractWhileStarting(w.adapter, () => {
    for (const run of w.store.live()) if (run.review) w.store.update(run.id, { move: RETRACTED });
  });
  const before = w.spend.length;
  await syncOrg(w.deps);
  const reviewer = w.reviewers()[0]!;
  expect(reviewer.state).toBe("stopped");
  expect(stops).toContain(reviewer.nativeId);
  expect(w.spend.slice(before).filter((line) => line.session === reviewer.nativeId)).toEqual([]);
});

test("a fixer that starts after its retraction is stopped and leaves no spend line open", async () => {
  const w = reviewWorld({ state: "completed" });
  const reviewer: SessionRecord = {
    ...w.writer,
    id: "ws_rv",
    nativeId: "r_1",
    intentKey: "intent-rv",
    review: { pullRequest: PR, round: 1, writer: w.writer.id },
    usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, activeSeconds: 0, cents: 10 },
  };
  const stops = retractWhileStarting(w.adapter, () => {
    for (const run of w.store.live()) if (run.fixes) w.store.update(run.id, { move: RETRACTED });
  });
  const reviewerEnded = { ...reviewer, state: "completed" as const };
  w.store.add(reviewerEnded);
  w.ceiling.cents = 2000;
  const result = await startFixer(w.deps, reviewerEnded, "BLOCKING: x", { token: "t", expiresAt: undefined });
  const fixer = w.store.forTask(REVIEW_TASK).find((run) => run.fixes);
  if (!fixer) throw new Error(`no fixer was reserved: ${JSON.stringify(result)}`);
  expect(fixer.state).toBe("stopped");
  expect(stops).toEqual([fixer.nativeId]);
  expect(w.spend.filter((line) => line.session === fixer.nativeId)).toEqual([]);
});

test("under a retracted delegation no reviewer and no fixer starts, and the pull request link stays readable", async () => {
  const { deps, store, delegations } = startWorld();
  await cloudStart(deps, TASK, "claude-sonnet-5-5");
  const [writer] = store.forTask(TASK);
  const writerId = writer!.delegation!;
  const ended = store.update(writer!.id, { move: { state: "completed", endedBy: "adapter" }, url: PR });
  delegations.retract(writerId, ADA, "wrong task");
  const internal: Internal = {
    ...deps.internal,
    forTask: async (task) => store.forTask(task),
    delegationSpend: async (id) => store.spendFor(id as DelegationId, 500),
  };
  const sync = { adapter: deps.adapter, internal, now: deps.now } as SyncDeps;
  const reviewDeps = { ...sync, review: reviewWorld().deps.review };
  await startReview(reviewDeps, ended ?? writer!, PR);
  expect(store.forTask(TASK).filter((run) => run.review || run.fixes)).toEqual([]);
  expect(store.get(writer!.id)?.url).toBe(PR);
});
