import { describe, expect, test } from "bun:test";
import { hostStart } from "@/hosted/host-start.ts";
import type { RunMessage } from "@/presence/run-wire.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { CREDENTIALS, MERGING } from "./fixtures/review-acting.ts";
import { HEAD_SHA } from "./fixtures/fake-github.ts";
import { hostWorld, PR, TASK } from "./fixtures/host-world.ts";
import { scope, seal } from "./fixtures/seal-fixtures.ts";

const PLACE = { login: "ada", machine: "box", harness: "claude-code" };
const answer = (run: RunMessage): string =>
  run.role.kind === "writer" ? `Opened it.\nWBOARD: DONE ${PR}` : "nit: fine\nBLOCKERS: 0\nWBOARD: REVIEW MERGE";

type World = ReturnType<typeof hostWorld>;

/** writerDone runs a host writer to its end and returns its id. */
async function writerDone(w: World): Promise<string> {
  await hostStart(w.starts, PLACE, TASK);
  await w.settle();
  return w.records()[0]!.id;
}

/** sweep runs one sync a second later and lets the host finish what it started. */
async function sweep(w: World) {
  w.now.at += 1_000;
  await syncOrg(w.deps);
  await w.settle();
}

const reviewers = (w: World) => w.records().filter((r) => r.review);

describe("a host writer's reviewer starts only on settled evidence (#312)", () => {
  test("a settled seal starts the review", async () => {
    const w = hostWorld(answer);
    await writerDone(w);
    await sweep(w);
    expect(reviewers(w)).toMatchObject([{ review: { round: 1 } }]);
  });

  test("a pending seal waits and reserves nothing, then starts once it settles", async () => {
    const w = hostWorld(answer);
    const id = await writerDone(w);
    w.seals[id] = [];
    await sweep(w);
    expect(reviewers(w)).toEqual([]);
    w.seals[id] = [seal({ runId: id, scopes: [scope({ endRef: HEAD_SHA })] })];
    await sweep(w);
    expect(reviewers(w)).toHaveLength(1);
  });

  test("a failed seal reserves a failed review with the reason", async () => {
    const w = hostWorld(answer);
    const id = await writerDone(w);
    w.seals[id] = [
      seal({
        runId: id,
        scopes: [scope({ status: "error", failure: "github_unavailable", endRef: null, patchIdentity: null })],
      }),
    ];
    await sweep(w);
    expect(reviewers(w)).toMatchObject([{ state: "failed", reason: expect.stringContaining("evidence unsettled") }]);
  });

  test("a provider_completed seal waits and reserves nothing", async () => {
    const w = hostWorld(answer);
    const id = await writerDone(w);
    w.seals[id] = [seal({ runId: id, scopes: [scope({ status: "missing", failure: "github_unavailable" })] })];
    await sweep(w);
    expect(reviewers(w)).toEqual([]);
  });

  test("a writer that never got a seal is failed for a person once the capture deadline is well past", async () => {
    const w = hostWorld(answer);
    const id = await writerDone(w);
    w.seals[id] = [];
    await sweep(w); // the sync learns the writer's end; the seal is still pending
    expect(reviewers(w)).toEqual([]);
    w.now.at += 2 * 60 * 60_000;
    await sweep(w);
    expect(reviewers(w)).toMatchObject([{ state: "failed", reason: expect.stringContaining("never sealed") }]);
  });

  test("a host MERGE on a seal that drifted goes to a person, as any host verdict does", async () => {
    const w = hostWorld(answer, { policy: MERGING, ...CREDENTIALS });
    const id = await writerDone(w);
    await sweep(w);
    w.seals[id] = [seal({ runId: id, scopes: [scope({ endRef: "f".repeat(40) })] })];
    await sweep(w);
    await sweep(w);
    const review = reviewers(w)[0]?.review;
    expect(review).toMatchObject({ verdict: "merge", action: { outcome: "human" } });
    expect(review?.action?.reason).toBe("a host verdict is advisory; a person merges");
    // The drifted seal is an objection of its own, so the override stays offered (#439).
    expect(review?.action?.noObjection).toBe(false);
  });
});
