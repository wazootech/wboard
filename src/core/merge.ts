import type { Task } from "@/core/task.ts";

/** mergeTasks merges lists in order. A task listed twice keeps the first copy, filling in project fields. */
export function mergeTasks(lists: Task[][]): Task[] {
  const byId = new Map<string, Task>();
  for (const task of lists.flat()) {
    const seen = byId.get(task.id);
    if (!seen) byId.set(task.id, task);
    else byId.set(task.id, { ...seen, status: seen.status ?? task.status, priority: seen.priority ?? task.priority });
  }
  return [...byId.values()];
}
