import { expect, test } from "bun:test";
import { MIN_FIX_CENTS } from "@/backend/review-policy/fixer.ts";
import { MIN_REVIEW_CENTS } from "@/backend/review-policy/reviewer.ts";
import type { SessionRecord } from "@/core/session.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { reviewed } from "./fixtures/review-acting.ts";
import { world } from "./fixtures/review-world.ts";

const usage = (cents: number) => ({
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  activeSeconds: 0,
  cents,
});

/** earlier is a settled run under the same delegation as the writer, on another task. */
const earlier = (writer: SessionRecord, cents: number): SessionRecord => ({
  ...writer,
  id: "ws_earlier",
  nativeId: "e_1",
  intentKey: "earlier",
  task: "acme/app#1",
  state: "completed",
  usage: usage(cents),
});

test("the reviewer's cap is the delegation's remainder, not the writer's", async () => {
  const w = world();
  w.store.add(earlier(w.writer, 200));
  w.finish();
  await syncOrg(w.deps);
  // 500 ceiling - 120 writer - 200 earlier = 180; the writer alone would leave 380.
  expect(w.reviewers()[0]).toMatchObject({ budgetCents: 180 });
});

test("a reviewer starts with nothing when the remainder is below the minimum", async () => {
  const w = world();
  w.store.add(earlier(w.writer, 500 - 120 - (MIN_REVIEW_CENTS - 1)));
  w.finish();
  await syncOrg(w.deps);
  expect(w.reviewers()).toMatchObject([
    { state: "failed", nativeId: "", reason: "too little budget is left to review" },
  ]);
});

test("a started run with no cost reading counts at its cap; a never-started one at nothing", async () => {
  const w = world();
  w.store.add({ ...earlier(w.writer, 0), usage: undefined, budgetCents: 100 });
  w.store.add({
    ...earlier(w.writer, 0),
    id: "ws_unstarted",
    intentKey: "unstarted",
    usage: undefined,
    budgetCents: 100,
    nativeId: "",
  });
  w.finish();
  await syncOrg(w.deps);
  // 500 ceiling - 120 writer - 100 for the started run = 280
  expect(w.reviewers()[0]).toMatchObject({ budgetCents: 280 });
});

test("the fixer's cap is the delegation's remainder, not the reviewer's", async () => {
  const r = await reviewed();
  r.store.add(earlier(r.writer, 200));
  r.say("fake_2", "iterate", "x must be 2", 20);
  await syncOrg(r.deps);
  // 500 - 120 writer - 200 earlier - 20 reviewer = 160.
  expect(r.fixers()[0]).toMatchObject({ budgetCents: 160 });
});

test("a fixer starts with nothing when the remainder is below the minimum", async () => {
  const r = await reviewed();
  r.store.add(earlier(r.writer, 200));
  r.say("fake_2", "iterate", "x must be 2", 500 - 120 - 200 - (MIN_FIX_CENTS - 1));
  await syncOrg(r.deps);
  expect(r.fixers()).toEqual([]);
});
