import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { CAPABILITIES, type ProviderProfile } from "@/core/scm/capability.ts";
import { absentOf, presentOf } from "@/core/scm/fact.ts";
import { gateGaps } from "@/core/scm/gap.ts";
import { refKey } from "@/core/scm/key.ts";
import type { ChangeView } from "@/core/scm/view.ts";

const github = { kind: "github", instance: "github.com" };
const entire = { kind: "entire", instance: "entire.io" };
const id = "repo_11111111-2222-3333-4444-555555555555";

function view(provider: typeof github, patch: string | null, trail: boolean): ChangeView {
  const repo = { repo: id, binding: { provider, id: "42" } } as const;
  const ref = { repo, id: "7" };
  const rev = (n: string) => ({ repo, id: n });
  return {
    ref: { ref, locator: trail ? "trail 7" : "o/r#7", url: null },
    status: "open",
    draft: false,
    evaluation: {
      at: rev("head"),
      checks: presentOf("passed"),
      review: trail ? absentOf("no approvals mapped") : presentOf("approved"),
      mergeable: trail ? absentOf("no merge step") : presentOf(true),
      requested: [],
    },
    messages: [],
    pin: { change: ref, base: rev("base"), head: rev("head"), patch },
    source: "feature",
    target: "main",
    targetIsDefault: true,
    fromFork: false,
    changedCount: presentOf(3),
  };
}

describe("change primitive", () => {
  const pr = view(github, null, false);
  const trail = view(entire, null, true);

  test("a PR and a Trail both type as ChangeView, and their keys differ with one id", () => {
    expect(refKey("change", pr.ref.ref)).not.toBe(refKey("change", trail.ref.ref));
  });

  test("the Trail fixture makes gateGaps name reviews and mergeability", () => {
    const profile: ProviderProfile = { provider: entire, has: [...CAPABILITIES], lacks: {} };
    const gaps = gateGaps({
      profile,
      evaluation: trail.evaluation,
      needs: ["checks", "reviews", "mergeability"],
      granted: [],
    });
    expect(gaps.map((d) => d.code)).toEqual(["human.reviews.fact_absent", "human.mergeability.fact_absent"]);
  });

  test("no file in src/core/scm imports a provider-specific module", () => {
    const dir = new URL("../src/core/scm/", import.meta.url);
    for (const name of readdirSync(dir)) {
      const text = readFileSync(new URL(name, dir), "utf8");
      expect(text).not.toMatch(/from "@\/(github|backend|worker|hosted)\b/);
    }
  });
});
