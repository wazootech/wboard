import { expect, test } from "bun:test";
import type { RunRecord } from "@/core/run.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { reviewed } from "./fixtures/review-acting.ts";

test("the reviewer and the fixer run under the writer's delegation and what is left of its budget (#140)", async () => {
  const w = await reviewed();
  const reviewer = w.reviewers()[0] as RunRecord;
  // The writer spent 120 of the delegation's 500 cents.
  expect([reviewer.delegation, reviewer.budgetCents]).toEqual([w.writer.delegation!, 380]);
  w.say("fake_2", "iterate", "", 90);
  await syncOrg(w.deps);
  const fixer = w.fixers()[0] as RunRecord;
  expect([fixer.delegation, fixer.budgetCents]).toEqual([w.writer.delegation!, 290]);
});
