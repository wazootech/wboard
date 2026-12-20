import type { ChangeView } from "@/core/scm/view.ts";
import { parseTaskId } from "@/core/task.ts";

/**
 * ownChange checks a change is the writer's own for `task`: open, into the default branch, not from a fork, and from
 * the branch wboard pushes for the task. It throws why it is not, with the messages a review has always given.
 */
export function ownChange(view: ChangeView, task: string): void {
  const number = parseTaskId(task)?.number;
  const branch = `wboard-${number}`;
  if (view.status !== "open") throw new Error("the pull request is not open");
  if (!view.targetIsDefault) throw new Error("the pull request does not target the default branch");
  if (view.fromFork) throw new Error("the pull request comes from a fork");
  if (view.source !== branch) throw new Error(`the pull request is not from ${branch}`);
}
