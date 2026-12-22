import { expect, test } from "bun:test";
import { cardReview } from "@/backend/review-policy/card.ts";
import { objected } from "@/backend/review-policy/objection.ts";
import { gate, type GateResult, type PullFacts } from "@/backend/review-policy/gate.ts";
import { DEFAULT_REVIEW_POLICY } from "@/core/definition/policy.ts";
import { type GapInput, gateGaps } from "@/core/scm/gap.ts";
import { GITHUB_PROFILE } from "@/github/profile.ts";
import { absentOf, presentOf, unknownOf } from "@/core/scm/fact.ts";
import type { RunRecord } from "@/core/run.ts";
import { NO_MERGE, withGaps } from "@/worker/review-gaps.ts";
import type { Reading } from "@/worker/review-seals.ts";
import { githubChecksReader } from "@/github/checks.ts";
import { githubWriteSide } from "@/github/review-settings.ts";
import { fakeGitHub, HEAD_SHA } from "./fixtures/fake-github.ts";
import { overrideWorld } from "./fixtures/override-world.ts";

const evaluation: GapInput["evaluation"] = {
  checks: presentOf("passed"),
  review: absentOf("none"),
  mergeable: presentOf(true),
};
const read = (over: object = {}) => ({ facts: { evaluation: { ...evaluation, ...over } } }) as unknown as Reading;
const merge: GateResult = { outcome: "merge", reason: "passed" };
const noChecks = { ...GITHUB_PROFILE, has: GITHUB_PROFILE.has.filter((c) => c !== "checks") };

test("no gap changes nothing, and an empty list allows nothing (#251)", () => {
  const human: GateResult = { outcome: "human", reason: "stale" };
  expect(withGaps(GITHUB_PROFILE, "merge", read(), merge)).toEqual(merge);
  expect(withGaps(GITHUB_PROFILE, "merge", read(), human)).toEqual(human);
});

test("a gap takes a merge away, and missing evidence stays an objection (#251)", () => {
  const turned = withGaps(noChecks, "merge", read(), merge);
  expect(turned).toMatchObject({ outcome: "human", reason: NO_MERGE, noObjection: false });
  expect(turned.ask?.code).toBe("human.checks.capability_lacking");
  expect(objected(turned)).toBe(true);
});

test("a gap never touches a fixer's round, and an error goes to a person (#251)", () => {
  const iterate: GateResult = { outcome: "iterate", reason: "changes" };
  expect(withGaps(noChecks, "iterate", read(), iterate)).toEqual(iterate);
  const broken = { facts: {} } as unknown as Reading;
  expect(withGaps(GITHUB_PROFILE, "merge", broken, merge).outcome).toBe("human");
});

const facts = (over: Partial<PullFacts>): PullFacts => ({
  paths: ["src/x.ts"],
  ciGreen: true,
  mergeable: true,
  requiredChecks: 1,
  head: "c".repeat(40),
  round: 1,
  truncated: false,
  versionBump: false,
  deploys: false,
  settlement: { state: "evidence_settled", unsettled: [], bound: true },
  ...over,
});
const open = { ...DEFAULT_REVIEW_POLICY, autoMerge: true, deploys: true, publishes: true };
const gaps = read({ checks: absentOf("none ran"), mergeable: unknownOf("computing") });

test.each([
  ["an always-human path", { paths: [".github/workflows/x.yml"], ciGreen: false, ci: "unavailable" }],
  ["a mode problem", { modeProblem: "a symlink", ciGreen: false, ci: "unavailable" }],
  ["a failed check", { ciGreen: false, ci: "red" }],
  ["unsettled evidence", { settlement: undefined, ciGreen: false, ci: "unavailable" }],
  ["a truncated review", { truncated: true, ciGreen: false, ci: "unavailable" }],
  ["a round past the last", { round: 9, ciGreen: false, ci: "unavailable" }],
] as const)("%s carries no question, whatever else is missing (#251)", (_name, over) => {
  const stopped = gate("merge", facts(over as Partial<PullFacts>), open);
  expect(stopped.outcome).toBe("human");
  expect(withGaps(noChecks, "merge", gaps, stopped).ask).toBeUndefined();
});

test("each cause asks its own question, and none suggests an answer (#251)", () => {
  const needs = ["checks", "reviews", "mergeability", "merge"] as const;
  const profile = { ...GITHUB_PROFILE, has: [] };
  const lacking = gateGaps({ profile, evaluation, needs, granted: [] });
  const checks = [absentOf("a"), unknownOf("u"), { ...unknownOf("u"), part: "required_list" }] as const;
  const read = [...checks.map((c) => ({ checks: c })), { required: presentOf(0) }, { required: unknownOf("u") }];
  const found = read.flatMap((over) =>
    gateGaps({
      profile: GITHUB_PROFILE,
      evaluation: { ...evaluation, ...over } as GapInput["evaluation"],
      needs: ["checks"],
      granted: [],
    }),
  );
  expect(found.map((d) => d.code.split(".")[2])).toEqual([
    "fact_absent",
    "fact_unknown",
    "required_unknown",
    "none_required",
    "required_unknown",
  ]);
  for (const { question } of [...lacking, ...found]) {
    expect(question).toEndWith("?");
    expect(question.length).toBeLessThan(120);
    expect(question).not.toStartWith("Merge ");
  }
});

test("the card shows what is left to decide (#251)", () => {
  const ask = { code: "human.checks.fact_absent", question: "Merge without passing checks?" };
  const action = { stage: "done", claim: "c", outcome: "human", reason: "why", at: 1, ask };
  const review = { pullRequest: "p", round: 1, writer: "w", verdict: "merge", action };
  const record = { id: "r", state: "completed", pilot: "ada", review } as unknown as RunRecord;
  expect(cardReview(record)).toMatchObject({ reason: "why", question: ask.question });
});

test("GitHub says which unknown checks are the unreadable list of required ones (#251)", async () => {
  const gh = fakeGitHub({ rulesStatus: 200, rulesBody: "null" });
  const { directory } = githubWriteSide({ org: "acme", fetch: gh.fetcher });
  const reader = githubChecksReader({ fetch: gh.fetcher, directory });
  const head = { repo: (await directory.resolve("acme/app"))!, id: HEAD_SHA };
  expect(await reader.readChecks(head, "main")).toMatchObject({ state: "unknown", part: "required_list" });
});

test("the Override preview shows the question beside the reason (#251)", async () => {
  const ask = { code: "human.checks.fact_absent", question: "Did anything check this?" };
  const w = await overrideWorld("human", {}, [], { ask });
  const { body } = await w.send("gate-override");
  expect(body).toMatchObject({ reason: "the reviewer asks for a person", question: ask.question });
});

test("one passed check and one cancelled asks without saying that none ran (#251)", async () => {
  const check = { name: "ci", app: { id: 15368 }, status: "completed" };
  const runs = [
    { ...check, conclusion: "success" },
    { ...check, name: "lint", conclusion: "cancelled" },
  ];
  const gh = fakeGitHub({ runs });
  const { directory } = githubWriteSide({ org: "acme", fetch: gh.fetcher });
  const reader = githubChecksReader({ fetch: gh.fetcher, directory });
  const head = { repo: (await directory.resolve("acme/app"))!, id: HEAD_SHA };
  const checks = await reader.readChecks(head, "main");
  const facts = { ...evaluation, checks };
  const [gap] = gateGaps({ profile: GITHUB_PROFILE, evaluation: facts, needs: ["checks"], granted: [] });
  expect(gap?.question).toStartWith("Some or all checks were cancelled, or none ran");
});
