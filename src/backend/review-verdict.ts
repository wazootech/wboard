/**
 * The reviewer's contract (#140): the goal a reviewer session gets, and the one line it ends with. Like goal.ts, wboard
 * reads only that last line and its one-line summary, never the findings above it.
 */

/** Verdict is what a reviewer decided: merge the pull request, send it back to the writer, or hand it to a person. */
export type Verdict = "merge" | "iterate" | "human";

/** ReviewReport is a reviewer's last line: its verdict and a one-line summary, at most SUMMARY_MAX characters. */
export interface ReviewReport {
  verdict: Verdict;
  summary: string;
}

/** SUMMARY_MAX caps what wboard keeps from a review, so it stays one line on a card. */
export const SUMMARY_MAX = 200;

/** ReviewInput is what a reviewer is given: the task, its pull request, and the round. Never the writer's transcript. */
export interface ReviewInput {
  /** task is the issue the pull request resolves, such as `wazootech/wboard#140`. */
  task: string;
  pullRequest: string;
  /** round is 1 for the first review. */
  round: number;
  maxRounds: number;
}

const MARKER = /^WBOARD:\s*REVIEW\s+(MERGE|ITERATE|HUMAN)\b[ \t]*(.*)$/gm;

/** reviewGoalFor is the goal for a reviewer session: an adversarial, read-only review that ends with a verdict line. */
export function reviewGoalFor(input: ReviewInput): string {
  const { task, pullRequest, round, maxRounds } = input;
  return [
    `Review pull request ${pullRequest}, which claims to resolve GitHub issue ${task}. This is round ${round} of ${maxRounds}.`,
    "",
    "Read the issue, the repository's AGENTS.md or README.md, and the pull request's diff with `gh`.",
    "Be adversarial: assume the change is wrong until the diff shows otherwise. Look for bugs, missed requirements,",
    "unsafe changes, missing tests, and broken repository rules.",
    "You are read-only. Do not push, comment, approve, or merge; your final message is your whole review.",
    "",
    "List each finding with a severity, the file and line, and a concrete fix:",
    "- blocker: wrong, unsafe, or breaks something; it must not merge.",
    "- major: a real problem the writer should fix before it merges.",
    "- minor: worth fixing, but it can merge without it.",
    "- nit: style or taste.",
    "",
    "End your final message with exactly one of these lines:",
    "WBOARD: REVIEW MERGE <one line: why it is ready>",
    "WBOARD: REVIEW ITERATE <one line: what the writer must fix>",
    "WBOARD: REVIEW HUMAN <one line: what a person must decide>",
    "Choose MERGE only with no blocker or major finding. Choose HUMAN when the change needs a judgment you cannot make.",
  ].join("\n");
}

/** readVerdict finds the last verdict line in a reviewer's message, or undefined when it gave none. */
export function readVerdict(text: string): ReviewReport | undefined {
  const last = [...text.matchAll(MARKER)].at(-1);
  if (!last) return undefined;
  const verdict = (last[1] ?? "").toLowerCase() as Verdict;
  return { verdict, summary: (last[2] ?? "").trim().slice(0, SUMMARY_MAX) };
}
