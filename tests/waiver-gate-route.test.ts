import { expect, test } from "bun:test";
import type { RunRecord } from "@/core/run.ts";
import { actOnReview } from "@/worker/review-act.ts";
import type { SyncDeps } from "@/worker/cloud-sync.ts";
import { internalFor } from "@/worker/internal.ts";
import { saveRun } from "@/worker/run-tables.ts";
import { fakeGitHub } from "./fixtures/fake-github.ts";
import { MERGING } from "./fixtures/review-acting.ts";
import { testSettings } from "./fixtures/review-settings.ts";
import { session } from "./fixtures/run-world.ts";
import { HEAD, waiverWorld } from "./fixtures/waiver-world.ts";

// The Done-when of #315: the waiver is signed by the real route into a real PresenceObject, and the real merge gate
// reads it from there. Auto-merge is on in this test only, and GitHub is fake.
async function gateWorld() {
  const w = await waiverWorld();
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
  /** judge runs the gate once on a MERGE review of `head`, and returns what it did. */
  const judge = async (id: string, head: string) => {
    const review = {
      pullRequest: w.record.done!,
      round: 1,
      writer: w.record.id,
      head,
      truncated: false,
      verdict: "merge" as const,
    };
    const reviewer: RunRecord = session({ id, intentKey: id, state: "completed", endedAt: w.since, review });
    saveRun(w.sql, reviewer, true);
    await actOnReview(deps, reviewer);
    return (await internal.get(id))?.review?.action;
  };
  return { w, judge, merges };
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
