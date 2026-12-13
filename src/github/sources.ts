import type { Config, SearchSource, Source } from "@/config/types.ts";
import type { Task } from "@/core/task.ts";
import type { GitHub } from "@/github/client.ts";
import { paginate } from "@/github/paginate.ts";
import { parseTask } from "@/github/parse.ts";
import { projectBands, readProject } from "@/github/project.ts";
import { SEARCH_QUERY } from "@/github/queries.ts";

export { statusQuery } from "@/github/project.ts";

async function search(github: GitHub, source: SearchSource): Promise<Task[]> {
  const items = await paginate(source.limit, async (first, after) => {
    const data = (await github.graphql(SEARCH_QUERY, { q: source.search, first, after })) as {
      search?: { nodes?: unknown; pageInfo?: unknown };
    };
    return { items: data?.search, pageInfo: data?.search?.pageInfo };
  });
  return items.flatMap((item) => parseTask(item) ?? []);
}

/**
 * readSource yields the tasks one source lists, a band at a time: a search is one band, and a project with `first:`
 * is two. Together the bands hold at most the source's `limit` tasks.
 */
export async function* readSource(github: GitHub, config: Config, source: Source): AsyncGenerator<Task[]> {
  if ("search" in source) {
    yield await search(github, source);
    return;
  }
  let left = source.limit;
  for (const query of projectBands(config, source)) {
    if (left <= 0) return;
    const band = await readProject(github, config, source, query, left);
    left -= band.length;
    yield band;
  }
}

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

/**
 * collectTasks reads every source at once and merges them in config order. `onBand`, when given, gets the tasks read
 * so far each time a band finishes, so a caller can show the first bands while the rest load.
 */
export async function collectTasks(github: GitHub, config: Config, onBand?: (tasks: Task[]) => void): Promise<Task[]> {
  const bands: Task[][][] = config.sources.map(() => []);
  await Promise.all(
    config.sources.map(async (source, index) => {
      for await (const band of readSource(github, config, source)) {
        bands[index]?.push(band);
        onBand?.(mergeTasks(bands.flat()));
      }
    }),
  );
  return mergeTasks(bands.flat());
}
