import { describe, expect, test } from "bun:test";
import {
  CAPABILITIES,
  CapabilityError,
  hasCapability,
  lackReason,
  profileProblem,
  type ProviderProfile,
} from "@/core/scm/capability.ts";

const provider = { kind: "github", instance: "github.com" };
const lacking = ["events", "push_branch"] as const;
const profile: ProviderProfile = {
  provider,
  has: CAPABILITIES.filter((c) => !(lacking as readonly string[]).includes(c)),
  lacks: { events: "no events API", push_branch: "sessions push themselves" },
};

describe("profileProblem", () => {
  test("a profile that lists every capability once, with reasons, is valid", () => {
    expect(profileProblem(profile)).toBeUndefined();
  });

  test("each reason is returned for its case", () => {
    expect(profileProblem(null)).toBe("profile is not an object");
    expect(profileProblem({ ...profile, provider: { kind: "X", instance: "h" } })).toStartWith(
      "profile has a bad provider: ",
    );
    expect(profileProblem({ ...profile, has: [...profile.has, "fly"] })).toBe(
      "profile names an unknown capability fly",
    );
    expect(profileProblem({ ...profile, lacks: { push_branch: "x" } })).toBe(
      "profile does not say whether it has events",
    );
    expect(profileProblem({ ...profile, has: [...profile.has, "merge"] })).toBe("profile both has and lacks merge");
    expect(profileProblem({ ...profile, has: [...profile.has, "events"] })).toBe("profile both has and lacks events");
    expect(profileProblem({ ...profile, lacks: { ...profile.lacks, events: " " } })).toBe(
      "profile lacks events without a reason",
    );
  });
});

describe("capability lookups", () => {
  test("hasCapability is false for a lacked capability; lackReason returns its reason", () => {
    expect(hasCapability(profile, "events")).toBe(false);
    expect(hasCapability(profile, "merge")).toBe(true);
    expect(lackReason(profile, "events")).toBe("no events API");
    expect(lackReason(profile, "merge")).toBe("not declared");
  });

  test("CapabilityError carries its capability", () => {
    const error = new CapabilityError("patches", "no diffs");
    expect(error.capability).toBe("patches");
    expect(error.message).toContain("no diffs");
    expect(error).toBeInstanceOf(Error);
  });
});
