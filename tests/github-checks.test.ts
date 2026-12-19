import { expect, test } from "bun:test";
import { ciOf, factsFrom } from "@/backend/review-policy/facts-from.ts";
import type { CheckState } from "@/backend/review-policy/ci.ts";
import { absentOf, presentOf, unknownOf } from "@/core/scm/fact.ts";
import { CHECK_STATES } from "@/github/checks.ts";

test("every GitHub check state maps to a fact and back to the same CI state", () => {
  const table: [CheckState, string][] = [
    ["green", "passed"],
    ["pending", "pending"],
    ["red", "failed"],
  ];
  for (const [state, result] of table) {
    expect(CHECK_STATES[state]).toEqual(presentOf(result as "passed"));
    expect(ciOf(CHECK_STATES[state])).toBe(state);
  }
  expect(CHECK_STATES.unavailable.state).toBe("absent");
  expect(ciOf(absentOf("none"))).toBe("unavailable");
});

test("unknown checks and unknown required checks throw", () => {
  expect(() => ciOf(unknownOf("cut short"))).toThrow("cut short");
  const pin = { head: { id: "abc" } };
  const view = { pin, evaluation: { mergeable: presentOf(true) } } as never;
  const review = { pullRequest: "p", round: 1, writer: "w", head: "abc", truncated: false };
  const patch = { paths: [], versionBump: false };
  expect(() => factsFrom(view, review, patch, presentOf("passed"), unknownOf("rules down"))).toThrow("rules down");
  const facts = factsFrom(view, review, patch, presentOf("passed"), presentOf(2));
  expect(facts).toMatchObject({ ci: "green", ciGreen: true, requiredChecks: 2, mergeable: true, mergeKnown: true });
  const waiting = { pin, evaluation: { mergeable: unknownOf("wait") } } as never;
  expect(factsFrom(waiting, review, patch, presentOf("pending"), absentOf("x"))).toMatchObject({
    mergeKnown: false,
    ci: "pending",
  });
});
