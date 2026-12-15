import { DEFAULT_ALWAYS_HUMAN } from "@/backend/review-policy/defaults.ts";
import { compileGlob, splitPath } from "@/backend/review-policy/glob.ts";
import { unsafePath } from "@/backend/review-policy/path.ts";
import { MAX_ROUNDS, type ReviewPolicy } from "@/backend/review-policy/policy.ts";
import type { Verdict } from "@/backend/review-policy/verdict.ts";

/**
 * The merge gate (#140): what wboard does with a reviewer's verdict, given the pull request's facts and the org's
 * policy. The reviewer only advises; the gate decides, and it fails closed: any doubt goes to a person.
 */

/** PullFacts is what wboard knows about a pull request when its review comes back. */
export interface PullFacts {
  /** ciGreen is true when every required check passed. */
  ciGreen: boolean;
  /** mergeable is true when GitHub would merge it now: no conflicts and no failing branch rules. */
  mergeable: boolean;
  /**
   * paths lists every file the pull request touches, relative to the repository root. A rename lists both its old
   * and its new path, so moving a file out of an always-human folder still needs a person.
   */
  paths: string[];
  /** versionBump is true when it changes a published version, so merging publishes. Only false means it does not. */
  versionBump: boolean;
  /** deploys is true when merging it deploys. Only false means it does not. */
  deploys: boolean;
  /** round is the review round, a positive integer, 1 for the first. */
  round: number;
}

/** GateOutcome is what to do next: merge, send the findings back to the writer, or ask a person. */
export type GateOutcome = "merge" | "iterate" | "human";

/** GateResult is the gate's decision and a short reason a person can read on the card. */
export interface GateResult {
  outcome: GateOutcome;
  reason: string;
}

/** MAX_PATHS caps the paths the gate matches, so a large pull request goes to a person instead of stalling it. */
export const MAX_PATHS = 300;

const human = (reason: string): GateResult => ({ outcome: "human", reason });

function pathProblem(facts: PullFacts, policy: ReviewPolicy): string | undefined {
  if (!Array.isArray(facts.paths) || facts.paths.length === 0) return "the pull request lists no changed paths";
  if (facts.paths.length > MAX_PATHS) return `the pull request changes more than ${MAX_PATHS} paths`;
  const odd = facts.paths.findIndex(unsafePath);
  if (odd !== -1) return `${String(facts.paths[odd])} is not a plain repository path`;
  if (!Array.isArray(policy.alwaysHuman)) return "the policy's always-human globs are not a list";
  const matchers = [...DEFAULT_ALWAYS_HUMAN, ...policy.alwaysHuman].map(compileGlob);
  const split = (facts.paths as string[]).map(splitPath);
  const index = split.findIndex((segments) => matchers.some((matches) => matches(segments)));
  return index === -1 ? undefined : `${String(facts.paths[index])} always needs a person`;
}

function mergeBlocker(facts: PullFacts, policy: ReviewPolicy): string | undefined {
  if (facts.ciGreen !== true) return "the reviewer passed it, but CI is not green";
  if (facts.mergeable !== true) return "the reviewer passed it, but GitHub cannot merge it";
  if (policy.autoMerge !== true) return "the reviewer passed it; auto-merge is off";
  if (facts.deploys !== false && policy.deploys !== true)
    return "the reviewer passed it; merging deploys, and auto-merging deploys is off";
  if (facts.versionBump !== false && policy.publishes !== true)
    return "the reviewer passed it; it bumps a version, and auto-merging publishes is off";
  return undefined;
}

/**
 * gate decides what happens to a reviewed pull request. It merges only when every fact and permission allows it, and
 * it does not trust the policy was parsed: it caps maxRounds at MAX_ROUNDS and checks alwaysHuman is a list.
 */
export function gate(verdict: Verdict | undefined, facts: PullFacts, policy: ReviewPolicy): GateResult {
  const problem = pathProblem(facts, policy);
  if (problem) return human(problem);
  if (verdict === "human") return human("the reviewer asked for a person");
  const { round } = facts;
  const valid = (n: number) => Number.isInteger(n) && n >= 1;
  if (!valid(round) || !valid(policy.maxRounds)) return human("the review round is not a positive integer");
  const maxRounds = Math.min(policy.maxRounds, MAX_ROUNDS);
  if (round > maxRounds) return human(`round ${round} is past the last round, ${maxRounds}`);
  const lastRound = round === maxRounds;
  if (lastRound && facts.ciGreen !== true) return human(`CI is still not green after round ${round}`);
  if (verdict === "iterate") {
    if (!lastRound) return { outcome: "iterate", reason: `the reviewer asked for changes in round ${round}` };
    return human(`the reviewer still wants changes after ${maxRounds} rounds`);
  }
  if (verdict !== "merge") return human("the reviewer gave no verdict wboard can read");
  const blocker = mergeBlocker(facts, policy);
  if (blocker) return human(blocker);
  return { outcome: "merge", reason: "the reviewer passed it, CI is green, and the policy allows the merge" };
}
