import { expect, test } from "bun:test";
import { cardReview } from "@/backend/review-policy/card.ts";
import type { RunRecord } from "@/core/run.ts";
import { syncHashOf } from "@/core/verdict/sync-hash.ts";
import { actOnReview } from "@/worker/review-act.ts";
import type { SyncDeps } from "@/worker/cloud-sync.ts";
import { internalFor } from "@/worker/internal.ts";
import { saveRun } from "@/worker/run-tables.ts";
import { grantThrough, MERGE_TERMS } from "./fixtures/delegation-fixture.ts";
import { fakeGitHub } from "./fixtures/fake-github.ts";
import { MERGING } from "./fixtures/review-acting.ts";
import { testSettings } from "./fixtures/review-settings.ts";
import { session } from "./fixtures/run-world.ts";
import { BASE_SHA, HEAD, waiverWorld } from "./fixtures/waiver-world.ts";

// The Done-when of #315: the waiver is signed by the real route into a real PresenceObject, and the real merge gate
// reads it from there. Auto-merge is on in this test only, and GitHub is fake.
async function gateWorld(stamped = false) {
  const profile = "prof_00000000-0000-4000-8000-000000000001";
  const w = await waiverWorld({ run: { profile, definition: { hash: "def-1", envelope: "env-1" } } });
  // The writer's delegation grants merge (#438), which no Start does yet.
  w.sql.exec("DELETE FROM delegations");
  const { delegation, task } = w.record;
  await grantThrough(w.object, "acme", "ef".repeat(32), delegation!, task, MERGE_TERMS);
  const merges: string[] = [];
  const checks = fakeGitHub();
  const github = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/merge")) {
      merges.push(String(init?.body));
      return Response.json({ merged: true, sha: "d".repeat(40) });
    }
    // Checks, branch rules and the tree come from the shared fake: a green required check.
    if (/\/(commits|branches|git)\//.test(url.pathname)) return checks.fetcher(url.href, init!);
    return w.githubFetch(input, init);
  }) as typeof fetch;
  const internal = internalFor("acme", w.object);
  const deps = {
    review: testSettings(github, { policy: MERGING, mergeToken: "merge-token", token: "read-token" }),
    internal,
    now: Date.now,
  } as unknown as SyncDeps;
  // What a review start reads, and what makes the gate decide from a saved record (#326).
  const bound = async (head: string) => ({
    verdictRecord: "due" as const,
    baseSha: BASE_SHA,
    patchIdentity: await w.gateIdentity(),
    syncHash: syncHashOf([{ path: "a.ts", sha: "c".repeat(40) }]),
    syncBase: "a".repeat(40),
    covered: ["a.ts"],
    findings: { blocking: 0, minor: 0, nit: 0, items: [] },
    head,
  });
  /** judge runs the gate once on a MERGE review of `head`, and returns what it did. */
  const judge = async (id: string, head: string) => {
    const review = {
      ...(stamped && (await bound(head))),
      pullRequest: w.record.done!,
      round: 1,
      writer: w.record.id,
      head,
      truncated: false,
      verdict: "merge" as const,
    };
    const reviewer: RunRecord = session({ id, intentKey: id, profile, state: "completed", endedAt: w.since, review });
    saveRun(w.sql, reviewer, true);
    await actOnReview(deps, reviewer);
    return (await internal.get(id))?.review?.action;
  };
  /** records is the saved verdicts of the work item, oldest first. */
  const records = async () => (await internal.verdicts!(w.record.task)) ?? [];
  const card = async (id: string) => cardReview((await internal.get(id))!);
  return { w, judge, merges, records, card };
}

test("a waiver signed through the route opens the gate for its patch, and says so", async () => {
  const { w, judge, merges } = await gateWorld();
  expect((await judge("ws_before", HEAD))?.reason).toStartWith("evidence_unsettled");
  expect(merges).toHaveLength(0);
  const signed = await w.send("waive-settlement");
  expect(signed.status).toBe(200);
  const action = await judge("ws_after", HEAD);
  expect(action).toMatchObject({ outcome: "merge", waiverId: signed.body.waiverId });
  expect(action?.reason).toEndWith(`evidence waived by ${signed.body.waiverId}`);
  expect(merges).toHaveLength(1);
});

test("a new commit closes it again", async () => {
  const { w, judge, merges } = await gateWorld();
  expect((await w.send("waive-settlement")).status).toBe(200);
  Object.assign(w.gh, { head: "e".repeat(40), line: "two" });
  expect((await judge("ws_new", "e".repeat(40)))?.reason).toStartWith("evidence_unsettled");
  expect(merges).toHaveLength(0);
});

test("a review judged from its saved record merges on a waiver only, and names it once", async () => {
  const { w, judge, merges, records, card } = await gateWorld(true);
  expect((await judge("ws_before", HEAD))?.reason).toStartWith("evidence_unsettled");
  // The stored record decides: it names no seal, since the capture failed.
  expect(await records()).toMatchObject([{ verifier: { runId: "ws_before" }, checkpointId: null }]);
  expect(merges).toHaveLength(0);
  const { waiverId } = (await w.send("waive-settlement")).body;
  const action = await judge("ws_after", HEAD);
  expect(action).toMatchObject({ outcome: "merge", waiverId });
  expect(action?.reason.match(/evidence waived by/g)).toHaveLength(1);
  expect(action?.reason).toEndWith(`evidence waived by ${waiverId}`);
  expect(await card("ws_after")).toMatchObject({ status: "merged", waiverId, reason: action?.reason });
  expect(await records()).toHaveLength(2);
  expect(merges).toHaveLength(1);
});

test("a saved record's waiver does not cover a new patch, or outlive its withdrawal", async () => {
  const moved = await gateWorld(true);
  expect((await moved.w.send("waive-settlement")).status).toBe(200);
  Object.assign(moved.w.gh, { head: "e".repeat(40), line: "two" });
  expect((await moved.judge("ws_new", "e".repeat(40)))?.reason).toStartWith("evidence_unsettled");
  const withdrawn = await gateWorld(true);
  const { waiverId } = (await withdrawn.w.send("waive-settlement")).body;
  expect((await withdrawn.w.send("withdraw-waiver", { body: { waiverId } })).status).toBe(200);
  expect((await withdrawn.judge("ws_gone", HEAD))?.reason).toStartWith("evidence_unsettled");
  expect([moved.merges, withdrawn.merges, (await moved.records()).length]).toEqual([[], [], 1]);
});
