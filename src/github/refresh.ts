import type { Config } from "@/config/types.ts";
import type { Task } from "@/core/task.ts";
import type { GitHub } from "@/github/client.ts";
import { readChanged } from "@/github/project.ts";
import { readSource } from "@/github/sources.ts";

/**
 * refreshLists brings the lists `readLists` returned up to date: each search is read again, and each project reads
 * only the items changed since `since`. An item removed from a project is not seen here; a full read catches it.
 */
export function refreshLists(github: GitHub, config: Config, lists: Task[][], since: number): Promise<Task[][]> {
  return Promise.all(
    config.sources.map(async (source, index) => {
      if ("search" in source) {
        const tasks: Task[] = [];
        for await (const band of readSource(github, config, source)) tasks.push(...band);
        return tasks;
      }
      const { keep, drop } = await readChanged(github, config, source, since);
      const gone = new Set([...drop, ...keep.map((task) => task.id)]);
      return [...(lists[index] ?? []).filter((task) => !gone.has(task.id)), ...keep];
    }),
  );
}
