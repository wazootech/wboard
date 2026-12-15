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

/** A marker anywhere, even quoted, counts toward the one-marker rule; only the exact form on the last line is read. */
const ANY_MARKER = /WBOARD:[ \t]*REVIEW/g;
const VERDICT_LINE = /^WBOARD:[ \t]+REVIEW[ \t]+(MERGE|ITERATE|HUMAN)(?:[ \t]+(.*?))?[ \t]*$/;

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
    "Never write the verdict marker anywhere except your last line, not even quoted from the diff.",
    "End your final message with exactly one of these lines:",
    "WBOARD: REVIEW MERGE <one line: why it is ready>",
    "WBOARD: REVIEW ITERATE <one line: what the writer must fix>",
    "WBOARD: REVIEW HUMAN <one line: what a person must decide>",
    "Choose MERGE only with no blocker or major finding. Choose HUMAN when the change needs a judgment you cannot make.",
  ].join("\n");
}

/**
 * readVerdict reads the verdict from a reviewer's message. The marker must be the last non-blank line and appear
 * nowhere else, so a marker quoted from the diff can never stand in for the reviewer's own; otherwise it is undefined.
 */
export function readVerdict(text: string): ReviewReport | undefined {
  if ((text.match(ANY_MARKER) ?? []).length !== 1) return undefined;
  const last = text
    .split(/\r?\n/)
    .filter((line) => line.trim() !== "")
    .at(-1);
  const match = last?.match(VERDICT_LINE);
  if (!match) return undefined;
  const verdict = (match[1] as string).toLowerCase() as Verdict;
  return { verdict, summary: (match[2] ?? "").slice(0, SUMMARY_MAX) };
}
