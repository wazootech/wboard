import type { Task } from "@/core/task.ts";

/** Stage is where a task stands. `claimed` and `coding` come from presence; the rest come from GitHub. */
export type Stage = "todo" | "claimed" | "coding" | "pr" | "ci" | "ci-failed" | "review" | "done";

/** STAGES lists every stage in board order, left to right. */
export const STAGES: readonly Stage[] = ["todo", "claimed", "coding", "pr", "ci", "ci-failed", "review", "done"];

/** githubStage reads a task's stage from GitHub alone: its state, linked pull request, checks, and review. */
export function githubStage(task: Task): Stage {
  if (task.state !== "open") return "done";
  const pull = task.pull;
  if (!pull || pull.state !== "open") return "todo";
  if (pull.draft || pull.review === "changes") return "pr";
  if (pull.checks === "failure") return "ci-failed";
  if (pull.checks === "pending") return "ci";
  return "review";
}

/** PresencePhase is the phase a holder reports. */
export type PresencePhase = "claimed" | "coding";

/** boardStage combines GitHub and presence. A held task with no pull request yet shows the holder's phase. */
export function boardStage(task: Task, phase?: PresencePhase): Stage {
  const stage = githubStage(task);
  if (stage === "todo" && phase) return phase;
  return stage;
}
