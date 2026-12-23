import { describe, expect, test } from "bun:test";
import { PATCH_PREFIX } from "@/core/verdict/diff-hash.ts";
import { verdictContentHash } from "@/core/verdict/hash.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { mergeCheckFor } from "@/worker/merge-grant.ts";
import { mergeRefusal } from "@/worker/override-checks.ts";
import { decisionOf, recordOverride } from "@/worker/override-store.ts";
import { RunEvents } from "@/worker/run-events.ts";
import { RunStore } from "@/worker/runs.ts";
import { type CheckRun, fakeGitHub, GREEN, HEAD_SHA, MERGE_SHA } from "./fixtures/fake-github.ts";
import { CREDENTIALS, MERGING } from "./fixtures/review-acting.ts";
import { TASK, world } from "./fixtures/review-world.ts";

const RED: CheckRun[] = [{ ...GREEN[0]!, conclusion: "failure" }];
const CLEAN = { blocking: 0, minor: 0, nit: 0, items: [] };

/** hostReview is a pass by a person's own host on a red pull request, decided by the real gate with its events. */
async function hostReview(tamper: (r: ReturnType<typeof world>) => void = () => {}) {
  const gh = fakeGitHub({ runs: RED });
  const w = world({}, { fetch: gh.fetcher, policy: MERGING, ...CREDENTIALS });
  const events = new RunEvents(
    w.log,
    () => "prof_ada",
    () => undefined,
  );
  const merging = mergeCheckFor(() => w.delegations);
  const store = new RunStore(w.sql, () => w.now.at, events, undefined, merging);
  const { reserve } = w.deps.internal;
  w.deps.internal.reserve = (record) => reserve({ ...record, kind: "local" });
  w.deps.internal.update = async (id, change) => store.update(id, change);
  w.finish();
  await syncOrg(w.deps);
  const session = w.adapter.sessions.get("fake_2")!;
  session.status = { state: "idle", reason: "end_turn", review: { verdict: "merge", summary: "", findings: CLEAN } };
  tamper(w);
  await syncOrg(w.deps);
  const run = w.reviewers()[0]!;
  const gate = () => w.log.range(0, 100).find((e) => e.kind === "gate_decided")!;
  return { ...w, store, run, gate };
}

describe("a decision the basic gate sends to a person still names the review's verdict (#140)", () => {
  test("a person who merged after a host review can record it", async () => {
    const w = await hostReview();
    const [verdict] = w.verdicts.forWorkItem(TASK);
    expect(verdict!.verifier.placement).toBe("local");
    expect(w.run.review!.action).toMatchObject({ outcome: "human", verdictId: verdict!.id });
    expect(w.run.review!.action).not.toHaveProperty("sameFamily");
    expect(w.run.review!.action).not.toHaveProperty("definition");
    expect(w.gate()).toMatchObject({ subject: { verdict_id: verdict!.id }, detail: { outcome: "human" } });
    expect(w.store.reviews()[TASK]).toMatchObject({ override: w.run.id, overrideFor: { userId: 42 } });
    const runs = {
      get: (id: string) => w.store.get(id),
      surelyOfItem: () => [],
      verdictHeads: () => [HEAD_SHA],
      verdict: (id: string) => w.verdicts.get(id),
    };
    const decision = decisionOf(w.log, runs, w.run.id);
    const patchIdentity = verdict!.patchIdentity!;
    expect(patchIdentity).toStartWith(PATCH_PREFIX);
    const seen = { headSha: HEAD_SHA, patchIdentity, mergeSha: MERGE_SHA };
    expect(mergeRefusal(w.log, decision, seen)).toBeUndefined();
    const merge = { sha: MERGE_SHA, bySelf: true as const };
    const asked = { person: `prof_${crypto.randomUUID()}`, decisionSeq: decision.event.seq, headSha: HEAD_SHA };
    const why = { reasonCategory: "verified_by_hand" as const, why: "checked", ownRun: true };
    expect(recordOverride(w.log, decision, { ...asked, ...why, patchIdentity, merge })).toMatchObject({
      merge: { sha: MERGE_SHA },
    });
  });

  const unusable: [string, (w: ReturnType<typeof world>) => void][] = [
    [
      "another pull request's",
      (w) =>
        void (w.deps.internal.verdicts = async (task) =>
          w.verdicts.forWorkItem(task).map((v) => {
            const moved = { ...v, pullRequest: "acme/app#99" };
            return { ...moved, id: `vrd_${verdictContentHash(moved)}` as typeof v.id };
          })),
    ],
    ["missing", (w) => void (w.deps.internal.verdicts = async () => [])],
    ["unreadable", (w) => void (w.deps.internal.verdicts = async () => Promise.reject(new Error("registry down")))],
    [
      "altered",
      (w) =>
        void (w.deps.internal.verdicts = async (task) =>
          w.verdicts.forWorkItem(task).map((v) => ({ ...v, recordedAt: v.recordedAt + 1 }))),
    ],
    [
      "superseded",
      (w) =>
        void (w.deps.internal.verdicts = async (task) =>
          w.verdicts.forWorkItem(task).flatMap((v) => [v, { ...v, id: "vrd_newer" as typeof v.id, supersedes: v.id }])),
    ],
  ];
  for (const [name, tamper] of unusable)
    test(`a ${name} record is not named, and the decision is the same at once`, async () => {
      const w = await hostReview(tamper);
      expect(w.run.review!.action).toMatchObject({
        stage: "done",
        outcome: "human",
        reason: "the reviewer passed it, but CI is not green",
      });
      expect(w.run.review!.action).not.toHaveProperty("verdictId");
    });
});
