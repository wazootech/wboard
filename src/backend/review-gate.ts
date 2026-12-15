import type { ReviewPolicy } from "@/backend/review-policy.ts";
import type { Verdict } from "@/backend/review-verdict.ts";

/**
 * The merge gate (#140): what wboard does with a reviewer's verdict, given the pull request's facts and the org's
 * policy. The reviewer only advises; the gate decides, and any doubt goes to a person.
 */

/** PullFacts is what wboard knows about a pull request when its review comes back. */
export interface PullFacts {
  /** ciGreen is true when every required check passed. */
  ciGreen: boolean;
  /** mergeable is true when GitHub would merge it now: no conflicts and no failing branch rules. */
  mergeable: boolean;
  /** paths lists every file the pull request touches, relative to the repository root. */
  paths: string[];
  /** versionBump is true when it changes a published version, so merging publishes. */
  versionBump: boolean;
  /** deploys is true when merging it deploys. */
  deploys: boolean;
  /** round is the review round, 1 for the first. */
  round: number;
}

/** GateOutcome is what to do next: merge, send the findings back to the writer, or ask a person. */
export type GateOutcome = "merge" | "iterate" | "human";

/** GateResult is the gate's decision and a short reason a person can read on the card. */
export interface GateResult {
  outcome: GateOutcome;
  reason: string;
}

/** globToRegExp turns a path glob into a pattern: `**` spans folders, `*` and `?` stay within one. */
export function globToRegExp(glob: string): RegExp {
  let pattern = "";
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i] as string;
    if (char === "*" && glob[i + 1] === "*") {
      const slash = glob[i + 2] === "/";
      pattern += slash ? "(?:.*/)?" : ".*";
      i += slash ? 2 : 1;
    } else if (char === "*") pattern += "[^/]*";
    else if (char === "?") pattern += "[^/]";
    else pattern += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${pattern}$`);
}

/** matchesGlob says whether a repository path matches a glob. A leading `./` or `/` on the path is ignored. */
export const matchesGlob = (path: string, glob: string): boolean => globToRegExp(glob).test(path.replace(/^\.?\//, ""));

function humanPath(paths: string[], globs: string[]): string | undefined {
  return paths.find((path) => globs.some((glob) => matchesGlob(path, glob)));
}

function mergeBlocker(facts: PullFacts, policy: ReviewPolicy): string | undefined {
  if (!facts.ciGreen) return "the reviewer passed it, but CI is not green";
  if (!facts.mergeable) return "the reviewer passed it, but GitHub cannot merge it";
  if (!policy.autoMerge) return "the reviewer passed it; auto-merge is off";
  if (facts.deploys && !policy.deploys)
    return "the reviewer passed it; merging deploys, and auto-merging deploys is off";
  if (facts.versionBump && !policy.publishes)
    return "the reviewer passed it; it bumps a version, and auto-merging publishes is off";
  return undefined;
}

/** gate decides what happens to a reviewed pull request. It merges only when every fact and permission allows it. */
export function gate(verdict: Verdict, facts: PullFacts, policy: ReviewPolicy): GateResult {
  const lastRound = facts.round >= policy.maxRounds;
  const path = humanPath(facts.paths, policy.alwaysHuman);
  if (path) return { outcome: "human", reason: `${path} always needs a person` };
  if (verdict === "human") return { outcome: "human", reason: "the reviewer asked for a person" };
  if (lastRound && !facts.ciGreen)
    return { outcome: "human", reason: `CI is still not green after round ${facts.round}` };
  if (verdict === "iterate") {
    if (!lastRound) return { outcome: "iterate", reason: `the reviewer asked for changes in round ${facts.round}` };
    return { outcome: "human", reason: `the reviewer still wants changes after ${policy.maxRounds} rounds` };
  }
  const blocker = mergeBlocker(facts, policy);
  if (blocker) return { outcome: "human", reason: blocker };
  return { outcome: "merge", reason: "the reviewer passed it, CI is green, and the policy allows the merge" };
}
