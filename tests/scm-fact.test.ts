import { describe, expect, test } from "bun:test";
import { absentOf, holds, presentOf, unknownOf } from "@/core/scm/fact.ts";

describe("holds", () => {
  test("is true only for a present fact whose value passes the test", () => {
    expect(holds(presentOf("passed"), (v) => v === "passed")).toBe(true);
    expect(holds(presentOf("failed"), (v) => v === "passed")).toBe(false);
  });

  test("absent and unknown facts never hold, even when the test accepts everything", () => {
    expect(holds(absentOf<string>("no checks"), () => true)).toBe(false);
    expect(holds(unknownOf<string>("cut short"), () => true)).toBe(false);
  });

  test("an unknown fact keeps its reason and is not equal to an absent one", () => {
    const unknown = unknownOf<boolean>("still computing");
    expect(unknown).toEqual({ state: "unknown", reason: "still computing" });
    expect(unknown).not.toEqual(absentOf<boolean>("still computing"));
  });
});
