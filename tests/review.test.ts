import { describe, expect, test } from "bun:test";
import { gate, matchesGlob, type PullFacts } from "@/backend/review-gate.ts";
import { DEFAULT_REVIEW_POLICY, parseReviewPolicy, type ReviewPolicy, reviewerFor } from "@/backend/review-policy.ts";
import { readVerdict, reviewGoalFor, SUMMARY_MAX } from "@/backend/review-verdict.ts";

const facts = (over: Partial<PullFacts> = {}): PullFacts => ({
  ciGreen: true,
  mergeable: true,
  paths: ["src/core/board.ts"],
  versionBump: false,
  deploys: false,
  round: 1,
  ...over,
});
const policy = (over: Partial<ReviewPolicy> = {}): ReviewPolicy => ({ ...DEFAULT_REVIEW_POLICY, ...over });
const open = policy({ autoMerge: true, deploys: true, publishes: true });

describe("gate", () => {
  test("merges a passed, green, mergeable pull request when the policy allows it", () => {
    expect(gate("merge", facts(), open).outcome).toBe("merge");
    expect(gate("merge", facts({ deploys: true, versionBump: true }), open).outcome).toBe("merge");
  });

  test("an always-human path goes to a person, whatever the verdict", () => {
    const touched = facts({ paths: ["src/core/board.ts", ".github/workflows/ci.yml"] });
    for (const verdict of ["merge", "iterate", "human"] as const) {
      expect(gate(verdict, touched, open)).toEqual({
        outcome: "human",
        reason: ".github/workflows/ci.yml always needs a person",
      });
    }
  });

  test("a HUMAN verdict goes to a person", () => {
    expect(gate("human", facts(), open)).toEqual({ outcome: "human", reason: "the reviewer asked for a person" });
  });

  test("CI that is still red after the last round goes to a person", () => {
    const red = facts({ ciGreen: false, round: 2 });
    expect(gate("iterate", red, open)).toEqual({ outcome: "human", reason: "CI is still not green after round 2" });
    expect(gate("merge", red, open).reason).toBe("CI is still not green after round 2");
  });

  test("ITERATE iterates before the last round, then goes to a person", () => {
    expect(gate("iterate", facts({ ciGreen: false }), open).outcome).toBe("iterate");
    expect(gate("iterate", facts({ round: 2 }), open)).toEqual({
      outcome: "human",
      reason: "the reviewer still wants changes after 2 rounds",
    });
    expect(gate("iterate", facts({ round: 2 }), policy({ maxRounds: 3 })).outcome).toBe("iterate");
  });

  test("MERGE goes to a person, saying why, when a fact or permission is missing", () => {
    const cases: [PullFacts, ReviewPolicy, string][] = [
      [facts({ ciGreen: false }), open, "the reviewer passed it, but CI is not green"],
      [facts({ mergeable: false }), open, "the reviewer passed it, but GitHub cannot merge it"],
      [facts(), policy(), "the reviewer passed it; auto-merge is off"],
      [
        facts({ deploys: true }),
        policy({ autoMerge: true }),
        "the reviewer passed it; merging deploys, and auto-merging deploys is off",
      ],
      [
        facts({ versionBump: true }),
        policy({ autoMerge: true, deploys: true }),
        "the reviewer passed it; it bumps a version, and auto-merging publishes is off",
      ],
    ];
    for (const [pull, rules, reason] of cases) expect(gate("merge", pull, rules)).toEqual({ outcome: "human", reason });
  });
});

describe("matchesGlob", () => {
  test("** spans folders, * and ? stay within one", () => {
    expect(matchesGlob(".github/workflows/ci.yml", ".github/workflows/**")).toBe(true);
    expect(matchesGlob("src/hosted/auth-routes.ts", "src/**/*auth*.ts")).toBe(true);
    expect(matchesGlob("src/auth.ts", "src/**/*auth*.ts")).toBe(true);
    expect(matchesGlob("./src/a.ts", "src/?.ts")).toBe(true);
    expect(matchesGlob("src/hosted/a.ts", "src/*.ts")).toBe(false);
    expect(matchesGlob("src/web/tokens.css", "src/**/*token*.ts")).toBe(false);
    expect(matchesGlob("srcXa.ts", "src.a.ts")).toBe(false);
  });

  test("the default globs cover the repository's sensitive files and leave others alone", () => {
    const human = (path: string) => DEFAULT_REVIEW_POLICY.alwaysHuman.some((glob) => matchesGlob(path, glob));
    for (const path of [
      ".github/CODEOWNERS",
      "src/presence/auth.ts",
      "src/hosted/oauth.ts",
      "src/worker/session-token.ts",
      "src/hosted/vault.ts",
      "src/backend/payer.ts",
      "src/backend/review-gate.ts",
    ])
      expect(human(path)).toBe(true);
    for (const path of ["src/core/board.ts", "README.md", "tests/payer.test.ts"]) expect(human(path)).toBe(false);
  });
});

describe("parseReviewPolicy", () => {
  test("fills missing fields with safe defaults", () => {
    expect(parseReviewPolicy({})).toEqual(DEFAULT_REVIEW_POLICY);
    expect(parseReviewPolicy({ autoMerge: true, maxRounds: 3 })).toMatchObject({
      autoMerge: true,
      deploys: false,
      maxRounds: 3,
    });
  });

  test("normalizes the pairing and globs a person sent", () => {
    const parsed = parseReviewPolicy({ mechanism: "custom", pairing: { " Opus ": "m" }, alwaysHuman: [" a/** "] });
    expect(parsed).toMatchObject({ mechanism: "custom", pairing: { opus: "m" }, alwaysHuman: ["a/**"] });
  });

  test("rejects a policy with any field of the wrong shape", () => {
    const bad: unknown[] = [
      null,
      [],
      "x",
      { mechanism: "robot" },
      { maxRounds: 0 },
      { maxRounds: 1.5 },
      { maxRounds: 99 },
      { autoMerge: "yes" },
      { deploys: 1 },
      { publishes: null },
      { alwaysHuman: "a/**" },
      { alwaysHuman: [""] },
      { pairing: {} },
      { pairing: [] },
      { pairing: { opus: 3 } },
    ];
    for (const body of bad) expect(parseReviewPolicy(body)).toBeUndefined();
  });
});

describe("reviewerFor", () => {
  test("pairs each writer family with a different reviewer", () => {
    expect(reviewerFor("claude-opus-5-5", DEFAULT_REVIEW_POLICY)).toBe("claude-fable-5-2");
    expect(reviewerFor("claude-sonnet-5-5", DEFAULT_REVIEW_POLICY)).toBe("claude-fable-5-2");
    expect(reviewerFor("claude-haiku-5-5", DEFAULT_REVIEW_POLICY)).toBe("claude-fable-5-2");
    expect(reviewerFor("claude-fable-5-2", DEFAULT_REVIEW_POLICY)).toBe("claude-opus-5-5");
    expect(reviewerFor("CLAUDE-OPUS-5", DEFAULT_REVIEW_POLICY)).toBe("claude-fable-5-2");
  });

  test("prefers the longest family, and finds none for an unknown model", () => {
    const rules = policy({ pairing: { opus: "a", "opus-5-5": "b" } });
    expect(reviewerFor("claude-opus-5-5", rules)).toBe("b");
    expect(reviewerFor("gpt-6", DEFAULT_REVIEW_POLICY)).toBeUndefined();
  });
});

describe("reviewer contract", () => {
  test("reads the last verdict line and its summary", () => {
    expect(readVerdict("Findings\nWBOARD: REVIEW ITERATE fix the test\nmore\nWBOARD: REVIEW MERGE looks good")).toEqual(
      {
        verdict: "merge",
        summary: "looks good",
      },
    );
    expect(readVerdict("WBOARD:  REVIEW HUMAN")).toEqual({ verdict: "human", summary: "" });
    expect(readVerdict(`WBOARD: REVIEW ITERATE ${"x".repeat(500)}`)?.summary).toHaveLength(SUMMARY_MAX);
  });

  test("ignores a missing, partial, or unknown verdict", () => {
    for (const text of [
      "",
      "WBOARD: DONE https://x",
      "say WBOARD: REVIEW MERGE",
      "WBOARD: REVIEW MERGED",
      "WBOARD: REVIEW maybe",
    ])
      expect(readVerdict(text)).toBeUndefined();
  });

  test("the goal is read-only, adversarial, has severities, and ends with the verdict lines", () => {
    const goal = reviewGoalFor({
      task: "wazootech/wboard#140",
      pullRequest: "https://github.com/wazootech/wboard/pull/141",
      round: 1,
      maxRounds: 2,
    });
    expect(goal).toContain("wazootech/wboard#140");
    expect(goal).toContain("round 1 of 2");
    expect(goal).toContain("read-only");
    expect(goal).toContain("adversarial");
    for (const severity of ["blocker", "major", "minor", "nit"]) expect(goal).toContain(`- ${severity}:`);
    const verdicts = goal.split("\n").filter((line) => line.startsWith("WBOARD: REVIEW "));
    expect(verdicts.map((line) => readVerdict(line)?.verdict)).toEqual(["merge", "iterate", "human"]);
  });
});
