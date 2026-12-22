import type { CheckState } from "@/core/scm/check-state.ts";
import { DEFAULT_ALWAYS_HUMAN } from "@/core/definition/defaults.ts";
import { FACTORY_ALWAYS_HUMAN } from "@/backend/review-policy/factory-paths.ts";
import { BudgetSpent, compileGlob, splitPath, type WorkBudget } from "@/core/definition/glob.ts";
import { isSwitchedOff, SWITCHED_OFF } from "@/backend/review-policy/objection.ts";
import { unsafePath } from "@/backend/review-policy/path.ts";
import { MAX_ORG_GLOBS, MAX_ROUNDS, type ReviewPolicy } from "@/core/definition/policy.ts";
import type { FailureReason } from "@/core/log/enums.ts";
import type { GateSettlement } from "@/core/seal/gate-input.ts";
import type { Verdict } from "@/backend/review-policy/verdict.ts";

/**
 * The merge gate (#140): what wboard does with a reviewer's verdict, given the pull request's facts and the org's
 * policy. The reviewer only advises; the gate decides, and it fails closed: any doubt goes to a person.
 */

/** PullFacts is what wboard knows about a pull request when its review comes back. */
export interface PullFacts {
  /** ciGreen is true when every required check passed. */
  ciGreen: boolean;
  /**
   * ci is how the checks went, when known. Pending or unavailable checks give the reason `checks_unavailable`: neither
   * green nor a failure, so they never merge and never send the writer to iterate (#170).
   */
  ci?: CheckState;
  /**
   * requiredChecks is how many checks the base branch requires, when read. Only a positive count lets a merge through:
   * without required checks wboard cannot tell the set of checks is complete (#170).
   */
  requiredChecks?: number;
  /** mergeable is true when GitHub would merge it now: no conflicts and no failing branch rules. */
  mergeable: boolean;
  /**
   * paths lists every file the pull request touches, relative to the repository root. A rename lists both its old
   * and its new path, so moving a file out of an always-human folder still needs a person.
   */
  paths: string[];
  /**
   * modeProblem says why a file's mode, a symlink, a submodule or an unknown one, blocks a merge. Only a merge reads it:
   * a fixer can still start (#219).
   */
  modeProblem?: string;
  /** versionBump is true when it changes a published version, so merging publishes. Only false means it does not. */
  versionBump: boolean;
  /** deploys is true when merging it deploys. Only false means it does not. */
  deploys: boolean;
  /** round is the review round, a positive integer, 1 for the first. */
  round: number;
  /** head is the commit the facts were read at, a full SHA. A merge may take only this commit. */
  head: string;
  /** truncated is true when the reviewer saw only part of the issue or the diff. Only false means it saw all of it. */
  truncated: boolean;
  /** settlement is how the writer's seals stand at `head` (#312). Only a MERGE reads it; missing refuses the merge. */
  settlement?: GateSettlement;
}

/** GateOutcome is what to do next: merge, send the findings back to the writer, or ask a person. */
export type GateOutcome = "merge" | "iterate" | "human";

/** GateResult is the gate's decision and a short reason a person can read on the card. */
export interface GateResult {
  outcome: GateOutcome;
  reason: string;
  /** failureReason is the event log's code for why, set where wboard words the reason and never read from it. */
  failureReason?: FailureReason;
  /** noObjection is set when the only reason a person merges is a policy switch (#439). */
  noObjection?: boolean;
  /** ask is the decision a capability or fact gap leaves to a person (#251). */
  ask?: { code: string; question: string };
  /** unmergeable marks the rule that stopped a merge as the provider's mergeability; it is never stored. */
  unmergeable?: true;
}

/** MAX_PATHS caps the paths the gate matches, so a large pull request goes to a person instead of stalling it. */
export const MAX_PATHS = 300;

/**
 * GATE_WORK_BUDGET caps the matching steps an org's own globs may spend in one gate call (#150). A hundred plain org
 * globs against MAX_PATHS ordinary paths spend a fraction of it; slow globs against long paths run out and go to a
 * person, in tens of milliseconds instead of tens of seconds.
 */
export const GATE_WORK_BUDGET = 2_000_000;

/** CHECKS_UNAVAILABLE starts the reason for checks that never all ran and passed, the failure reason of #170. */
export const CHECKS_UNAVAILABLE = "checks_unavailable";

/** NO_REQUIRED_CHECKS is why a passed review on a base branch that requires no checks goes to a person. */
export const NO_REQUIRED_CHECKS = `${CHECKS_UNAVAILABLE}: the base branch requires no checks, so wboard cannot tell the set is complete`;

const SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const human = (reason: string): GateResult => ({ outcome: "human", reason });
/**
 * blocked is human() for a reason wboard words itself, so its leading code is wboard's too. A reason that starts with a
 * path or another author's text never comes here.
 */
function blocked(reason: string): GateResult {
  const code = (["evidence_unsettled", CHECKS_UNAVAILABLE] as const).find((c) => reason.startsWith(`${c}:`));
  return { ...human(reason), ...(code && { failureReason: code }) };
}
const isObject = (value: unknown): value is object => typeof value === "object" && value !== null;

function inputProblem(facts: PullFacts, policy: ReviewPolicy): string | undefined {
  if (!isObject(facts)) return "the pull request's facts are missing";
  if (!isObject(policy)) return "the review policy is missing";
  if (typeof facts.head !== "string" || !SHA.test(facts.head)) return "the reviewed head commit is unknown";
  return undefined;
}

function pathProblem(facts: PullFacts, policy: ReviewPolicy, budget: WorkBudget): string | undefined {
  if (!Array.isArray(facts.paths) || facts.paths.length === 0) return "the pull request lists no changed paths";
  if (facts.paths.length > MAX_PATHS) return `the pull request changes more than ${MAX_PATHS} paths`;
  const odd = facts.paths.findIndex(unsafePath);
  if (odd !== -1) return `${String(facts.paths[odd])} is not a plain repository path`;
  if (!Array.isArray(policy.alwaysHuman)) return "the policy's always-human globs are not a list";
  // The defaults' cost is known and bounded; only the org's own globs spend from the budget.
  const own = policy.alwaysHuman.filter((glob) => !DEFAULT_ALWAYS_HUMAN.includes(glob));
  if (own.length > MAX_ORG_GLOBS) return `the policy adds more than ${MAX_ORG_GLOBS} always-human globs`;
  const matchers = [
    ...DEFAULT_ALWAYS_HUMAN.map((glob) => compileGlob(glob)),
    ...FACTORY_ALWAYS_HUMAN.map((glob) => compileGlob(glob)),
    ...own.map((g) => compileGlob(g, budget)),
  ];
  const split = (facts.paths as string[]).map(splitPath);
  const index = split.findIndex((segments) => matchers.some((matches) => matches(segments)));
  return index === -1 ? undefined : `${String(facts.paths[index])} always needs a person`;
}

/** notGreen says why checks that are not green block a merge: a failure, or checks that never all ran. */
function notGreen(facts: PullFacts, failed: string): string {
  const unavailable = facts.ci === "pending" || facts.ci === "unavailable";
  return unavailable ? `${CHECKS_UNAVAILABLE}: the checks were cancelled, missing or never finished` : failed;
}

/** evidenceBlocker says why the writer's evidence is not settled at the reviewed head (#312); only a MERGE reads it. */
function evidenceBlocker(facts: PullFacts): string | undefined {
  const s = facts.settlement;
  if (!s) return "evidence_unsettled: settlement unknown";
  if (s.state === "evidence_settled" && s.bound && s.unsettled.length === 0) return undefined;
  // A signed waiver, verified and checked against this seal, its unsettled scopes and the live patch, supersedes it.
  if (s.waived === true && typeof s.waiverId === "string") return undefined;
  if (s.state === "not_applicable") return "evidence_unsettled: no seal for this run (it predates seals)";
  const repos = s.unsettled.length > 0 ? ` (${s.unsettled.join(", ")})` : "";
  return `evidence_unsettled: ${s.bound || s.state !== "evidence_settled" ? s.state : "no seal for this head"}${repos}`;
}

/** Stop is why a merge is blocked, marked when the rule is mergeability. */
type Stop = string | { reason: string; unmergeable: true };

function mergeBlocker(facts: PullFacts, policy: ReviewPolicy): Stop | undefined {
  // A cut review weakens a MERGE, not an ITERATE: a reviewer who saw the start can still send findings back (#242).
  if (facts.truncated !== false) return "the reviewer saw only part of the issue or the diff";
  if (facts.ciGreen !== true) return notGreen(facts, "the reviewer passed it, but CI is not green");
  const required = facts.requiredChecks;
  if (typeof required !== "number" || !(required > 0)) return NO_REQUIRED_CHECKS;
  if (facts.mergeable !== true)
    return { reason: "the reviewer passed it, but GitHub cannot merge it", unmergeable: true };
  if (policy.autoMerge !== true) return SWITCHED_OFF.autoMerge;
  if (facts.deploys !== false && policy.deploys !== true) return SWITCHED_OFF.deploys;
  if (facts.versionBump !== false && policy.publishes !== true) return SWITCHED_OFF.publishes;
  return undefined;
}

/**
 * gate decides what happens to a reviewed pull request. It merges only when every fact and permission allows it, and
 * it trusts none of its input: missing or malformed facts or policy, an unknown head, matching that runs
 * past GATE_WORK_BUDGET, or anything that throws goes to a person. It caps maxRounds at MAX_ROUNDS.
 */
export function gate(verdict: Verdict | undefined, facts: PullFacts, policy: ReviewPolicy): GateResult {
  try {
    return decide(verdict, facts, policy);
  } catch (error) {
    if (error instanceof BudgetSpent) return human(error.message);
    return human("the gate could not read the pull request's facts or the policy");
  }
}

function decide(verdict: Verdict | undefined, facts: PullFacts, policy: ReviewPolicy): GateResult {
  const problem = inputProblem(facts, policy);
  if (problem) return human(problem);
  if (verdict === "human") return human("the reviewer asked for a person");
  const { round } = facts;
  const valid = (n: number) => Number.isInteger(n) && n >= 1;
  if (!valid(round) || !valid(policy.maxRounds)) return human("the review round is not a positive integer");
  const maxRounds = Math.min(policy.maxRounds, MAX_ROUNDS);
  if (round > maxRounds) return human(`round ${round} is past the last round, ${maxRounds}`);
  const lastRound = round === maxRounds;
  if (lastRound && facts.ciGreen !== true)
    return blocked(notGreen(facts, `CI is still not green after round ${round}`));
  if (verdict === "iterate") {
    if (!lastRound) return { outcome: "iterate", reason: `the reviewer asked for changes in round ${round}` };
    return human(`the reviewer still wants changes after ${maxRounds} rounds`);
  }
  if (verdict !== "merge") return human("the reviewer gave no verdict wboard can read");
  // An always-human path stops the merge, not the fixer (#212): only a MERGE verdict reads the paths.
  const pathBlocker = pathProblem(facts, policy, { left: GATE_WORK_BUDGET });
  if (pathBlocker) return human(pathBlocker);
  if (facts.modeProblem !== undefined) return human(String(facts.modeProblem));
  const blocker = evidenceBlocker(facts) ?? mergeBlocker(facts, policy);
  if (typeof blocker === "object") return { ...blocked(blocker.reason), unmergeable: true };
  if (blocker) return { ...blocked(blocker), ...(isSwitchedOff(blocker) && { noObjection: true }) };
  return { outcome: "merge", reason: "the reviewer passed it, CI is green, and the policy allows the merge" };
}
