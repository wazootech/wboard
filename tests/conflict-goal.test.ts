import { expect, test } from "bun:test";
import { CONFLICT_LINES, goalFor } from "@/backend/goal.ts";
import { fixGoalFor } from "@/backend/review-policy/fixer.ts";

const LINE = CONFLICT_LINES.join("\n");

test("the writer and fixer goals tell a session what to do when a conflict stops CI (#331)", () => {
  expect(LINE).toContain("--json mergeable");
  expect(LINE).toContain("CONFLICTING");
  expect(LINE).toContain("Never rebase or force-push.");
  expect(goalFor("acme/app#7", "wboard-7", 500)).toContain(LINE);
  const fix = fixGoalFor({
    task: "acme/app#7",
    pullRequest: "https://github.com/acme/app/pull/9",
    round: 1,
    findings: "x",
    budgetCents: 250,
  });
  expect(fix).toContain(LINE);
});
