import { describe, expect, test } from "bun:test";
import { GATE_WORK_BUDGET, gate, MAX_PATHS, NO_REQUIRED_CHECKS, type PullFacts } from "@/backend/review-policy/gate.ts";
import { BudgetSpent, compileGlob, splitPath } from "@/backend/review-policy/glob.ts";
import { MAX_PATH_DEPTH, MAX_PATH_LENGTH } from "@/backend/review-policy/path.ts";
import { DEFAULT_REVIEW_POLICY, MAX_ORG_GLOBS, type ReviewPolicy } from "@/backend/review-policy/policy.ts";
import type { Verdict } from "@/backend/review-policy/verdict.ts";

const facts = (over: Partial<PullFacts> = {}): PullFacts => ({
  ciGreen: true,
  requiredChecks: 1,
  mergeable: true,
  paths: ["src/core/board.ts"],
  versionBump: false,
  deploys: false,
  round: 1,
  head: HEAD,
  truncated: false,
  settlement: { state: "evidence_settled", unsettled: [], bound: true },
  ...over,
});
const policy = (over: Partial<ReviewPolicy> = {}): ReviewPolicy => ({ ...DEFAULT_REVIEW_POLICY, ...over });
const open = policy({ autoMerge: true, deploys: true, publishes: true });
const loose = (value: unknown) => value as never;
const HEAD = "a".repeat(40);
const plainFacts = () => facts();

describe("gate", () => {
  test("merges a passed, green, mergeable pull request when the policy allows it", () => {
    expect(gate("merge", facts(), open)).toEqual({
      outcome: "merge",
      reason: "the reviewer passed it, CI is green, and the policy allows the merge",
    });
    expect(gate("merge", facts({ deploys: true, versionBump: true }), open).outcome).toBe("merge");
  });

  test("a worker's instructions always need a person, other workers files do not (#379)", () => {
    const touched = facts({ paths: ["workers/a/worker.md"] });
    expect(gate("merge", touched, open)).toEqual({
      outcome: "human",
      reason: "workers/a/worker.md always needs a person",
    });
    expect(gate("merge", facts({ paths: ["workers/x.ts"] }), open).outcome).toBe("merge");
    expect(gate("merge", facts({ paths: ["workers/a/b/worker.md"] }), open).outcome).toBe("merge");
  });

  test("an always-human path stops the merge, not the fixer (#212)", () => {
    const touched = facts({ paths: ["src/core/board.ts", ".github/workflows/ci.yml"] });
    for (const verdict of ["merge", "human"] as const) {
      expect(gate(verdict, touched, open).outcome).toBe("human");
    }
    expect(gate("merge", touched, open).reason).toBe(".github/workflows/ci.yml always needs a person");
    expect(gate("iterate", touched, open).outcome).toBe("iterate");
    const readme = facts({ paths: ["README.md"] });
    expect(gate("iterate", readme, open).outcome).toBe("iterate");
    expect(gate("merge", readme, open)).toEqual({ outcome: "human", reason: "README.md always needs a person" });
    expect(gate("iterate", facts({ paths: ["README.md"], round: 2 }), open).outcome).toBe("human");
  });

  test("a mode problem stops the merge, not the fixer (#219)", () => {
    const odd = facts({ modeProblem: "the file mode of a/a b/b is unknown" });
    expect(gate("merge", odd, open)).toEqual({ outcome: "human", reason: "the file mode of a/a b/b is unknown" });
    expect(gate("iterate", odd, open).outcome).toBe("iterate");
  });

  test("the default globs apply even when a policy leaves them out", () => {
    const stripped = policy({ ...open, alwaysHuman: [] });
    expect(gate("merge", facts({ paths: ["src/backend/review-policy/gate.ts"] }), stripped).outcome).toBe("human");
    expect(gate("merge", facts({ paths: ["docs/x.md"] }), policy({ ...open, alwaysHuman: ["docs"] })).reason).toBe(
      "docs/x.md always needs a person",
    );
  });

  test("missing or odd paths go to a person", () => {
    expect(gate("merge", facts({ paths: [] }), open).reason).toBe("the pull request lists no changed paths");
    expect(gate("merge", facts({ paths: loose(undefined) }), open).reason).toBe(
      "the pull request lists no changed paths",
    );
    for (const path of ["src/../.github/x", "./.github/x", "src\\auth.ts", "/etc/x", "a//b", ""])
      expect(gate("merge", facts({ paths: [path] }), open).reason).toBe(`${path} is not a plain repository path`);
  });

  test("a HUMAN verdict goes to a person", () => {
    expect(gate("human", facts(), open)).toEqual({ outcome: "human", reason: "the reviewer asked for a person" });
  });

  test("an unknown or missing verdict goes to a person", () => {
    for (const verdict of [undefined, "bogus", "", "MERGE"])
      expect(gate(verdict as Verdict, facts(), open)).toEqual({
        outcome: "human",
        reason: "the reviewer gave no verdict wboard can read",
      });
  });

  test("a round that is not a positive integer goes to a person", () => {
    for (const round of [0, -1, 1.5, Number.NaN, loose("1")])
      expect(gate("iterate", facts({ round }), open).reason).toBe("the review round is not a positive integer");
    expect(gate("iterate", facts(), policy({ maxRounds: 0 })).outcome).toBe("human");
  });

  test("CI that is still not green after the last round goes to a person", () => {
    const red = facts({ ciGreen: false, round: 2 });
    expect(gate("iterate", red, open)).toEqual({ outcome: "human", reason: "CI is still not green after round 2" });
    expect(gate("merge", red, open).reason).toBe("CI is still not green after round 2");
    expect(gate("iterate", facts({ ciGreen: loose(undefined), round: 3 }), open).outcome).toBe("human");
  });

  test("ITERATE iterates before the last round, then goes to a person", () => {
    expect(gate("iterate", facts({ ciGreen: false }), open)).toEqual({
      outcome: "iterate",
      reason: "the reviewer asked for changes in round 1",
    });
    expect(gate("iterate", facts({ round: 2 }), open)).toEqual({
      outcome: "human",
      reason: "the reviewer still wants changes after 2 rounds",
    });
    expect(gate("iterate", facts({ round: 2 }), policy({ maxRounds: 3 })).outcome).toBe("iterate");
  });

  test("no required checks on the base branch never merge, but still iterate (#170)", () => {
    expect(gate("merge", facts({ requiredChecks: 0 }), open)).toEqual({
      outcome: "human",
      reason: NO_REQUIRED_CHECKS,
      failureReason: "checks_unavailable",
    });
    expect(gate("iterate", facts({ requiredChecks: 0 }), open).outcome).toBe("iterate");
  });

  test("MERGE goes to a person, saying why, when a fact or permission is missing", () => {
    const cases: [PullFacts, ReviewPolicy, string][] = [
      [facts({ ciGreen: false }), open, "the reviewer passed it, but CI is not green"],
      [facts({ ciGreen: loose("yes") }), open, "the reviewer passed it, but CI is not green"],
      [facts({ requiredChecks: 0 }), open, NO_REQUIRED_CHECKS],
      [facts({ requiredChecks: undefined }), open, NO_REQUIRED_CHECKS],
      [facts({ requiredChecks: loose(Number.NaN) }), open, NO_REQUIRED_CHECKS],
      [facts({ ciGreen: false, ci: "unavailable" }), open, expect.stringContaining("checks_unavailable") as never],
      [facts({ mergeable: false }), open, "the reviewer passed it, but GitHub cannot merge it"],
      [facts({ mergeable: loose(undefined) }), open, "the reviewer passed it, but GitHub cannot merge it"],
      [facts(), policy(), "the reviewer passed it; auto-merge is off"],
      [facts(), policy({ autoMerge: loose("true") }), "the reviewer passed it; auto-merge is off"],
    ];
    for (const [pull, rules, reason] of cases)
      expect(gate("merge", pull, rules)).toMatchObject({ outcome: "human", reason });
  });

  test("deploys and publishes each need their own permission, and a missing fact counts as yes", () => {
    const deploying = "the reviewer passed it; merging deploys, and auto-merging deploys is off";
    const publishing = "the reviewer passed it; it bumps a version, and auto-merging publishes is off";
    const onlyPublishes = policy({ autoMerge: true, publishes: true });
    const onlyDeploys = policy({ autoMerge: true, deploys: true });
    expect(gate("merge", facts({ deploys: true }), onlyPublishes).reason).toBe(deploying);
    expect(gate("merge", facts({ deploys: true }), onlyDeploys).outcome).toBe("merge");
    expect(gate("merge", facts({ versionBump: true }), onlyDeploys).reason).toBe(publishing);
    expect(gate("merge", facts({ versionBump: true }), onlyPublishes).outcome).toBe("merge");
    expect(gate("merge", facts({ deploys: loose(undefined) }), onlyPublishes).reason).toBe(deploying);
    expect(gate("merge", facts({ versionBump: loose(undefined) }), onlyDeploys).reason).toBe(publishing);
  });
});

describe("gate refuses paths a glob could miss (round 2)", () => {
  const facts = (paths: unknown[]): PullFacts => ({ ...plainFacts(), paths }) as unknown as PullFacts;
  const open: ReviewPolicy = { ...DEFAULT_REVIEW_POLICY, autoMerge: true, deploys: true, publishes: true };
  test.each([
    [[".github/workflows/evil\n.yml"]],
    [[".github/workflows/ci.yml\n"]],
    [["\n.github/workflows/ci.yml"]],
    [["a b/package.json"]],
    [[".github/workflows/deploy.yml\r", "package.json\r"]],
    [[" src/app.ts"]],
    [[undefined]],
    [["src/app.ts", undefined]],
  ])("%p goes to a person", (paths) => {
    expect(gate("merge", facts(paths), open).outcome).toBe("human");
  });
});

describe("gate does not trust an unparsed policy (#145)", () => {
  const allow = policy({ autoMerge: true, deploys: true, publishes: true });

  test("caps maxRounds at MAX_ROUNDS", () => {
    const endless = policy({ ...allow, maxRounds: 99 });
    expect(gate("iterate", facts({ round: 4 }), endless).outcome).toBe("iterate");
    expect(gate("iterate", facts({ round: 5 }), endless).reason).toBe(
      "the reviewer still wants changes after 5 rounds",
    );
    expect(gate("merge", facts({ round: 6 }), endless).reason).toBe("round 6 is past the last round, 5");
  });

  test("a round past the last one goes to a person, even with MERGE", () => {
    expect(gate("merge", facts({ round: 3 }), allow)).toEqual({
      outcome: "human",
      reason: "round 3 is past the last round, 2",
    });
    expect(gate("merge", facts({ round: 2 }), allow).outcome).toBe("merge");
  });

  test("a maxRounds that is not a positive integer goes to a person", () => {
    for (const maxRounds of [Number.NaN, 1.5, 0, loose("2"), loose(undefined)])
      expect(gate("iterate", facts(), policy({ ...allow, maxRounds })).reason).toBe(
        "the review round is not a positive integer",
      );
  });

  test("an alwaysHuman that is not a list goes to a person", () => {
    for (const alwaysHuman of [loose(undefined), loose("docs/**"), loose({ 0: "docs" })])
      expect(gate("merge", facts(), policy({ ...allow, alwaysHuman })).reason).toBe(
        "the policy's always-human globs are not a list",
      );
  });

  test("an alwaysHuman glob that cannot be read covers every path", () => {
    for (const glob of [loose(3), "a|b", "x//y"])
      expect(gate("merge", facts(), policy({ ...allow, alwaysHuman: [glob] })).outcome).toBe("human");
  });

  test("deploys and publishes count only when exactly true", () => {
    for (const flag of [loose(undefined), loose("true"), loose(1)]) {
      expect(gate("merge", facts({ deploys: true }), policy({ ...allow, deploys: flag })).outcome).toBe("human");
      expect(gate("merge", facts({ versionBump: true }), policy({ ...allow, publishes: flag })).outcome).toBe("human");
    }
  });
});

describe("gate refuses paths a checkout could alias (#145)", () => {
  const allow = policy({ autoMerge: true, deploys: true, publishes: true });
  test.each([
    ["package.json."],
    ["scripts /x.ts"],
    ["package.json::$DATA"],
    ["package.json\u200b"],
    ["\u0085package.json"],
    ["package.jso\u006e\u0301"],
    [".github"],
    ["scripts"],
    ["ſcripts/x.ts"],
    ["packag~1.jso"],
    ["GITHUB~1/workflows/evil.yml"],
    ["te\ufb06s/review-gate.test.ts"],
    ["Docker\ufb01le"],
    ["se\u00dfion.ts"],
    ["src/acce\u00df.ts"],
    ["src/a\ufe0f.ts"],
  ])("%p goes to a person", (path) => {
    expect(gate("merge", facts({ paths: [path] }), allow).outcome).toBe("human");
  });
});

describe("gate bounds its work (#148)", () => {
  const allow = policy({ autoMerge: true, deploys: true, publishes: true });

  test("more than MAX_PATHS paths go to a person before any matching", () => {
    const many = Array.from({ length: MAX_PATHS + 1 }, (_, i) => `src/a${i}.ts`);
    expect(gate("merge", facts({ paths: many }), allow).reason).toBe("the pull request changes more than 300 paths");
    expect(gate("merge", facts({ paths: many.slice(1) }), allow).outcome).toBe("merge");
  });

  const deep = (i: number) => `${"a/".repeat(MAX_PATH_DEPTH - 1)}x${i}`.padEnd(MAX_PATH_LENGTH, "b");
  const wide = (i: number) => `${i}${"a".repeat(MAX_PATH_LENGTH - 4)}`;
  const longPaths = Array.from({ length: MAX_PATHS }, (_, i) => (i % 2 ? deep(i) : wide(i)));
  const slow = ["**/*a*a*a*a*a*c", "**/a/**/a/**/c", "*a*a*a*a*a*a*a*c", "a/**/*a*/**/c"];
  const slowGlobs = Array.from({ length: MAX_ORG_GLOBS }, (_, i) => slow[i % slow.length] + "x".repeat(i % 50));

  test("slow org globs against long paths stop at the work budget and go to a person", () => {
    expect(gate("merge", facts({ paths: longPaths }), policy({ ...allow, alwaysHuman: slowGlobs }))).toEqual({
      outcome: "human",
      reason: "matching the changed paths took too long",
    });
  });

  test("the budget counts steps: slow globs stop at exactly the budget, and plain ones spend little", () => {
    const budget = { left: GATE_WORK_BUDGET };
    const matchers = slowGlobs.map((glob) => compileGlob(glob, budget));
    const run = () => longPaths.map(splitPath).forEach((path) => matchers.forEach((matches) => matches(path)));
    expect(run).toThrow(BudgetSpent);
    expect(budget.left).toBe(-1);
    const plain = { left: GATE_WORK_BUDGET };
    const globs = Array.from({ length: MAX_ORG_GLOBS }, (_, i) => compileGlob(`docs/part-${i}/**/*.md`, plain));
    const ordinary = Array.from({ length: MAX_PATHS }, (_, i) => splitPath(`src/backend/review-policy/file-${i}.ts`));
    for (const path of ordinary) for (const matches of globs) matches(path);
    expect(GATE_WORK_BUDGET - plain.left).toBeLessThan(GATE_WORK_BUDGET / 10);
  });

  test("more than MAX_ORG_GLOBS org globs go to a person", () => {
    const alwaysHuman = Array.from({ length: MAX_ORG_GLOBS + 1 }, (_, i) => `docs/${i}`);
    expect(gate("merge", facts(), policy({ ...allow, alwaysHuman })).reason).toBe(
      `the policy adds more than ${MAX_ORG_GLOBS} always-human globs`,
    );
    expect(gate("merge", facts(), policy({ ...allow, alwaysHuman: alwaysHuman.slice(1) })).outcome).toBe("merge");
  });
});

describe("gate fails closed on malformed input (#150)", () => {
  const allow = policy({ autoMerge: true, deploys: true, publishes: true });

  test("null or missing facts or policy go to a person instead of throwing", () => {
    for (const bad of [null, undefined, "facts", 3])
      expect(gate("merge", loose(bad), allow)).toEqual({
        outcome: "human",
        reason: "the pull request's facts are missing",
      });
    for (const bad of [null, undefined, "policy"])
      expect(gate("merge", facts(), loose(bad))).toEqual({ outcome: "human", reason: "the review policy is missing" });
  });

  test("an unknown head, or a review that saw only part of the pull request, goes to a person", () => {
    for (const head of [loose(undefined), "", "abc", "A".repeat(40), "a".repeat(41), loose(1)])
      expect(gate("merge", facts({ head }), allow).reason).toBe("the reviewed head commit is unknown");
    expect(gate("merge", facts({ head: "0".repeat(64) }), allow).outcome).toBe("merge");
    for (const truncated of [true, loose(undefined), loose("false"), loose(0)])
      expect(gate("merge", facts({ truncated }), allow).reason).toBe(
        "the reviewer saw only part of the issue or the diff",
      );
  });

  test("a cut issue or diff stops a merge but not an iterate (#242)", () => {
    const cut = gate("iterate", facts({ truncated: true }), allow);
    expect(cut.outcome).toBe("iterate");
    expect(gate("merge", facts({ truncated: true }), allow).outcome).toBe("human");
    expect(gate("iterate", facts({ truncated: true, round: 3 }), allow).outcome).toBe("human");
  });

  test("a fact or policy field that throws when read goes to a person", () => {
    const trap = Object.defineProperty(facts(), "ciGreen", {
      get: () => {
        throw new Error("boom");
      },
    });
    expect(gate("merge", trap, allow)).toEqual({
      outcome: "human",
      reason: "the gate could not read the pull request's facts or the policy",
    });
    const hostile = policy({
      ...allow,
      alwaysHuman: new Proxy([], {
        get: () => {
          throw new Error("boom");
        },
      }),
    });
    expect(gate("merge", facts(), hostile).outcome).toBe("human");
  });
});
