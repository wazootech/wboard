import { expect, test } from "bun:test";
import { CANCELLED_LINES, goalFor, readReport } from "@/backend/goal.ts";
import { fixGoalFor } from "@/backend/review-policy/fixer.ts";

const LINE = CANCELLED_LINES.join("\n");
const PULL = "https://github.com/acme/app/pull/9";

test("the writer and fixer goals do not call a check cancelled before it ran a blocker (#168)", () => {
  expect(LINE).toContain("cancelled before any of its steps ran");
  expect(LINE).toContain("report DONE");
  expect(goalFor("acme/app#7", "wboard-7", 500)).toContain(LINE);
  const fix = { task: "acme/app#7", pullRequest: PULL, round: 1, findings: "x", budgetCents: 250 };
  expect(fixGoalFor(fix)).toContain(LINE);
});

test("a done report still counts when the message names the cancelled checks above it", () => {
  const message = `Cancelled before it ran: check (macos-latest).\nWBOARD: DONE ${PULL}`;
  expect(readReport(message)).toEqual({ kind: "done", detail: PULL });
});
