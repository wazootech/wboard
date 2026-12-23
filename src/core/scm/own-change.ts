import type { ChangeView } from "@/core/scm/view.ts";
import { branchFor } from "@/core/task.ts";
import { Said } from "@/core/scm/transient.ts";

/**
 * ownChange checks a change is the writer's own for `task`: open, into the default branch, not from a fork, and from
 * the branch wboard pushes for the task. It throws why it is not, with the messages a review has always given. With
 * `mergedToo`, a merged change passes as an open one does; a closed one never does.
 */
export function ownChange(view: ChangeView, task: string, mergedToo = false): void {
  const branch = branchFor(task);
  const merged = mergedToo && view.status === "merged";
  if (!merged && view.status !== "open") throw new Said("the pull request is not open");
  if (!view.targetIsDefault) throw new Said("the pull request does not target the default branch");
  if (view.fromFork) throw new Said("the pull request comes from a fork");
  if (view.source !== branch) throw new Said(`the pull request is not from ${branch}`);
}
