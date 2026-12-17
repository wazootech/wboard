import { byPriority } from "@/core/board.ts";
import { githubColumn } from "@/core/column.ts";
import type { Task } from "@/core/task.ts";

/** Suggestion is a task worth picking up, and why it ranks where it does. */
export interface Suggestion {
  task: Task;
  reason: string;
}

/**
 * suggestNext ranks what `login` could pick up: open issues with no pull request, that nobody holds, and that are
 * unassigned or assigned to `login`. Your own assigned issues come first, then by priority, then the most recent.
 */
export function suggestNext(tasks: Task[], held: ReadonlySet<string>, login: string, limit = 5): Suggestion[] {
  const me = login.toLowerCase();
  const mine = (task: Task) => task.assignees.some((name) => name.toLowerCase() === me);
  return tasks
    .filter((task) => task.kind === "issue" && githubColumn(task) === "todo" && !held.has(task.id))
    .filter((task) => task.assignees.length === 0 || mine(task))
    .toSorted((a, b) => Number(mine(b)) - Number(mine(a)) || byPriority(a, b))
    .slice(0, limit)
    .map((task) => ({
      task,
      reason: [mine(task) ? "assigned to you" : "unassigned", task.priority ?? "no priority", task.status]
        .filter(Boolean)
        .join(", "),
    }));
}
