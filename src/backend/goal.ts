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

/** goalFor is the goal for one task: the outcome and how to report it, never step-by-step instructions. */
export function goalFor(task: string, branch: string): string {
  const [repo, number] = task.split("#");
  return [
    `Resolve GitHub issue ${repo}#${number}. The repository is checked out at /workspace/repo.`,
    "",
    `Done when: a pull request from branch \`${branch}\` that closes #${number} is open, and its CI is green.`,
    "Read the issue and the repository's AGENTS.md or README.md first, and follow them.",
    "`gh` is signed in through GH_TOKEN; use it to read the issue and to open the pull request.",
    "",
    "Your budget is capped. Spend it on the change, not on polishing notes.",
    "End your final message with exactly one of these lines:",
    "WBOARD: DONE <the pull request URL>",
    "WBOARD: BLOCKED <one line on what you need from a person>",
  ].join("\n");
}

/** branchFor names the branch a session pushes for a task, such as `wboard-123`. */
export const branchFor = (task: string): string => `wboard-${task.split("#")[1]}`;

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
