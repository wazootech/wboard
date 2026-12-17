import type { Task } from "@/core/task.ts";

/** ColumnName is where a task stands. `claimed` and `coding` come from presence; the rest come from GitHub. */
export type ColumnName = "todo" | "claimed" | "coding" | "pr" | "ci" | "ci-failed" | "review" | "done";

/** COLUMNS lists every column in board order, left to right. */
export const COLUMNS: readonly ColumnName[] = ["todo", "claimed", "coding", "pr", "ci", "ci-failed", "review", "done"];

/** githubColumn reads a task's column from GitHub alone: its state, linked pull request, checks, and review. */
export function githubColumn(task: Task): ColumnName {
  if (task.state !== "open") return "done";
  const pull = task.pull;
  if (!pull || pull.state !== "open") return "todo";
  if (pull.draft || pull.review === "changes") return "pr";
  if (pull.checks === "failure") return "ci-failed";
  if (pull.checks === "pending") return "ci";
  return "review";
}

/** Activity is the activity a holder reports. */
export type Activity = "claimed" | "coding";

/** boardColumn combines GitHub and presence. A held task with no pull request yet shows the holder's activity. */
export function boardColumn(task: Task, activity?: Activity): ColumnName {
  const column = githubColumn(task);
  if (column === "todo" && activity) return activity;
  return column;
}
