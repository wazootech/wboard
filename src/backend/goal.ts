/**
 * The goal a cloud session gets, and the one line it ends with to say how it went. wboard never reads a session's
 * conversation: it looks only for this line in the session's last message, and keeps at most a link from it.
 */

/** SessionReport is what a session's last line says: it is done (with its pull request), or it is blocked (and why). */
export interface SessionReport {
  kind: "done" | "blocked";
  /** The pull request link for done, or a short reason for blocked, at most REPORT_MAX characters. */
  detail: string;
}

/** REPORT_MAX caps what wboard keeps from a report, so it stays a link or a line. */
export const REPORT_MAX = 200;

const MARKER = /^WBOARD:\s*(DONE|BLOCKED)\b[ \t]*(.*)$/gm;
const PULL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/;

/**
 * dollars writes cents as dollars, such as 141 as `$1.41` and 500 as `$5`, never below `$0`. Whole dollars drop the
 * cents, unlike the web view's `$5.00`.
 */
export const dollars = (cents: number): string => `$${(Math.max(0, cents) / 100).toFixed(2).replace(/\.00$/, "")}`;

/**
 * budgetLines tells a session what it has to spend and to push working commits before about 80% of it is gone, since
 * the provider stops a session at its cap, mid-edit, and unpushed work is lost.
 */
export const budgetLines = (budgetCents: number): string[] => [
  `Your budget is ${dollars(budgetCents)}. Commit and push working changes to the branch before about 80% of it`,
  `(${dollars(Math.floor(budgetCents * 0.8))}) is spent: the session is stopped at the cap, and unpushed work is lost.`,
  "Commit and push after each working fix; do not hold changes until the end.",
];

/**
 * CONFLICT_LINES tell a session what to do when no checks start after a push: GitHub does not run `pull_request`
 * checks on a pull request that conflicts with main (#331).
 */
export const CONFLICT_LINES: string[] = [
  "If no checks start after a push, read `gh pr view <number> --json mergeable`. If it says CONFLICTING, run",
  "`git fetch origin`, merge `origin/main` into your branch, resolve the conflicts so that both changes survive, run",
  "the checks again and push. Never rebase or force-push.",
];

/**
 * CANCELLED_LINES tell a session that a check GitHub cancelled before it ran anything is not its failure (#168). Only
 * the report changes: the merge gate still does not count that check as green.
 */
export const CANCELLED_LINES: string[] = [
  "A check that GitHub cancelled before any of its steps ran is not a failure of your work, and you may not be",
  "able to run it again. If every other check passed, report DONE, and name the cancelled checks above that line.",
  "A check that failed, or was cancelled after a step ran, still has to pass. If every check was cancelled, report BLOCKED.",
];

/** DELIVER_LINE is the line an agent ends with when the host is to deliver its work (#399). */
export const DELIVER_LINE = "WBOARD: DELIVER";

/** HOST_DELIVERS_LINES tell an agent that only edits files who commits, pushes and opens the pull request. */
export const HOST_DELIVERS_LINES: string[] = [
  "wboard commits, pushes and opens the pull request for you after you end. Leave your changes in that folder. Do not",
  "commit, push or call `gh`; you have no network.",
];

/** DELIVERY_ENDING is how such an agent ends: its title and description, or what blocks it. */
export const DELIVERY_ENDING: string[] = [
  "When the work is done, end your final message with this line, then a title and a short description of the change",
  "for the pull request:",
  DELIVER_LINE,
  "TITLE: <one line>",
  "<what changed and why>",
  "If you cannot finish, end instead with exactly this line:",
  "WBOARD: BLOCKED <one line on what you need from a person>",
];

/** cloudFixLines are the end of the goal of a fixer that pushes its own work. */
export const cloudFixLines = (budgetCents: number): string[] => [
  ...budgetLines(budgetCents),
  "",
  "Done when: every BLOCKING finding is fixed, the branch is pushed, and its CI is green.",
  ...CONFLICT_LINES,
  ...CANCELLED_LINES,
  "End your final message with exactly one of these lines:",
  "WBOARD: DONE <the pull request URL>",
  "WBOARD: BLOCKED <one line on what you need from a person>",
];

/** hostFixLines are the end of a fixer's goal when the host delivers its work. */
export const hostFixLines = (budgetCents: number): string[] => [
  `Your budget is ${dollars(budgetCents)}.`,
  "",
  "Done when: every BLOCKING finding is fixed, and the checks you can run here pass.",
  ...HOST_DELIVERS_LINES,
  ...DELIVERY_ENDING,
];

/** hostGoal is goalFor for an agent whose work the host delivers. */
function hostGoal(repo: string, number: string, budgetCents: number): string {
  return [
    `Resolve GitHub issue ${repo}#${number}. The repository is checked out at /workspace/repo.`,
    "",
    `Done when: the change that resolves #${number} is made in that folder, and the checks you can run here pass.`,
    "Read the issue below and the repository's AGENTS.md or README.md first, and follow them.",
    ...HOST_DELIVERS_LINES,
    "",
    `Your budget is ${dollars(budgetCents)}. Spend it on the change, not on polishing notes.`,
    ...DELIVERY_ENDING,
  ].join("\n");
}

/** goalFor is the goal for one task: the outcome and how to report it, never step-by-step instructions. */
export function goalFor(task: string, branch: string, budgetCents: number, hostDelivers = false): string {
  const [repo = "", number = ""] = task.split("#");
  if (hostDelivers) return hostGoal(repo, number, budgetCents);
  return [
    `Resolve GitHub issue ${repo}#${number}. The repository is checked out at /workspace/repo.`,
    "",
    `Done when: a pull request from branch \`${branch}\` that closes #${number} is open, and its CI is green.`,
    "Read the issue and the repository's AGENTS.md or README.md first, and follow them.",
    // A later writer on an open, green pull request must still answer its review (#277).
    `If a pull request from \`${branch}\` is already open, read the issue body (\`gh issue view ${number}\`) and the`,
    "pull request's comments (`gh pr view <number> --comments`), fix every BLOCKING finding of its latest review, and",
    "push to the branch before you report done: an open pull request with green CI is not done while one remains.",
    "`gh` is signed in through GH_TOKEN; use it to read the issue and to open the pull request.",
    ...CONFLICT_LINES,
    ...CANCELLED_LINES,
    "",
    ...budgetLines(budgetCents),
    "Spend it on the change, not on polishing notes.",
    "End your final message with exactly one of these lines:",
    "WBOARD: DONE <the pull request URL>",
    "WBOARD: BLOCKED <one line on what you need from a person>",
  ].join("\n");
}

/**
 * readReport finds the last report line in a session's message. A done report counts only with a GitHub pull request
 * link, so a session cannot mark itself done without one.
 */
export function readReport(text: string): SessionReport | undefined {
  const last = [...text.matchAll(MARKER)].at(-1);
  if (!last) return undefined;
  const detail = (last[2] ?? "").trim().slice(0, REPORT_MAX);
  if (last[1] === "DONE") return PULL.test(detail) ? { kind: "done", detail } : undefined;
  return { kind: "blocked", detail: detail || "the session asked for help" };
}
