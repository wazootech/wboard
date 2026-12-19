import { describe, expect, test } from "bun:test";
import { CAPABILITIES, type ProviderProfile } from "@/core/scm/capability.ts";
import { absentOf, presentOf, unknownOf } from "@/core/scm/fact.ts";
import { gateGaps, type GateNeed } from "@/core/scm/gap.ts";
import type { ChangeEvaluation } from "@/core/scm/view.ts";

const provider = { kind: "github", instance: "github.com" };
const repo = { repo: "repo_11111111-2222-3333-4444-555555555555", binding: { provider, id: "42" } } as const;
const full: ProviderProfile = { provider, has: [...CAPABILITIES], lacks: {} };
const evaluation: ChangeEvaluation = {
  at: { repo, id: "abc" },
  checks: presentOf("passed"),
  review: presentOf("approved"),
  mergeable: presentOf(true),
  requested: [],
};
const needs: GateNeed[] = ["checks", "reviews", "mergeability", "merge"];

function lacking(...names: ProviderProfile["has"]): ProviderProfile {
  return {
    provider,
    has: full.has.filter((c) => !names.includes(c)),
    lacks: Object.fromEntries(names.map((n) => [n, `no ${n}`])),
  };
}

describe("gateGaps", () => {
  test("a full profile with present facts and merge granted gives no decisions", () => {
    expect(gateGaps({ profile: full, evaluation, needs, granted: ["merge"] })).toEqual([]);
  });

  test("a profile that lacks checks gives capability_lacking even when the fact says present", () => {
    const [d] = gateGaps({ profile: lacking("checks"), evaluation, needs: ["checks"], granted: [] });
    expect(d?.code).toBe("human.checks.capability_lacking");
    expect(d?.reason).toBe("no checks");
  });

  test("absent and unknown checks each give a decision", () => {
    const absent = { ...evaluation, checks: absentOf<"passed">("none configured") };
    const unknown = { ...evaluation, checks: unknownOf<"passed">("read failed") };
    const a = gateGaps({ profile: full, evaluation: absent, needs: ["checks"], granted: [] });
    const u = gateGaps({ profile: full, evaluation: unknown, needs: ["checks"], granted: [] });
    expect(a.map((d) => d.code)).toEqual(["human.checks.fact_absent"]);
    expect(u.map((d) => d.code)).toEqual(["human.checks.fact_unknown"]);
    expect(u[0]?.reason).toBe("read failed");
  });

  test("unknown mergeable gives human.mergeability.fact_unknown", () => {
    const e = { ...evaluation, mergeable: unknownOf<boolean>("computing") };
    const codes = gateGaps({ profile: full, evaluation: e, needs: ["mergeability"], granted: [] }).map((d) => d.code);
    expect(codes).toEqual(["human.mergeability.fact_unknown"]);
  });

  test("merge not granted gives write_not_granted; a profile lacking merge gives capability_lacking", () => {
    const a = gateGaps({ profile: full, evaluation, needs: ["merge"], granted: [] });
    expect(a.map((d) => d.code)).toEqual(["human.merge.write_not_granted"]);
    const b = gateGaps({ profile: lacking("merge"), evaluation, needs: ["merge"], granted: [] });
    expect(b.map((d) => d.code)).toEqual(["human.merge.capability_lacking"]);
  });

  test("names every lacking need in needs order, and empty needs gives none", () => {
    const profile = lacking("reviews", "checks");
    const codes = gateGaps({ profile, evaluation, needs, granted: ["merge"] }).map((d) => d.code);
    expect(codes).toEqual(["human.checks.capability_lacking", "human.reviews.capability_lacking"]);
    expect(gateGaps({ profile, evaluation, needs: [], granted: [] })).toEqual([]);
  });

  test("every question is one sentence under 120 characters", () => {
    const profile = lacking("checks", "reviews", "mergeability", "merge");
    for (const d of gateGaps({ profile, evaluation, needs, granted: [] })) {
      expect(d.question.length).toBeLessThan(120);
    }
  });
});
