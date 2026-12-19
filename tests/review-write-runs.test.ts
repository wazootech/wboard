import { expect, test } from "bun:test";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { reviewed } from "./fixtures/review-acting.ts";
import { TASK } from "./fixtures/review-world.ts";

const MAX_REASON =
  "the delegation's maximum of 1 write runs is reached (1 authoring, 0 fixer); a person must supersede it";

test("the loop stops at the round cap inside a larger maximum, and names the rounds", async () => {
  const r = await reviewed(undefined, undefined, { maxWriteRuns: 3 });
  r.say("fake_2", "iterate", "x must be 2");
  await syncOrg(r.deps);
  const [fixer] = r.fixers();
  r.done(fixer!.nativeId);
  await syncOrg(r.deps);
  const second = r.reviewers().find((record) => record.review?.round === 2)!;
  r.say(second.nativeId, "iterate", "x is still 1");
  await syncOrg(r.deps);
  expect(r.action(2)).toMatchObject({ outcome: "human", reason: "the reviewer still wants changes after 2 rounds" });
  expect(r.store.reviews()[TASK]).toMatchObject({ status: "needs-you", round: 2 });
  expect(r.fixers()).toHaveLength(1);
});

test("the loop stops at the maximum inside a larger round cap, and the card carries the refusal unchanged", async () => {
  const r = await reviewed(undefined, undefined, { maxWriteRuns: 1 });
  r.say("fake_2", "iterate", "x must be 2");
  await syncOrg(r.deps);
  expect(r.action()).toMatchObject({ outcome: "human", reason: MAX_REASON });
  expect(r.fixers()).toEqual([]);
  expect(r.store.reviews()[TASK]).toMatchObject({ status: "needs-you", reason: MAX_REASON });
});
