import type { Config, SearchSource, Source } from "@/config/types.ts";
import { mergeTasks } from "@/core/merge.ts";
import type { Task } from "@/core/task.ts";
import type { GitHub } from "@/github/client.ts";
import { paginate } from "@/github/paginate.ts";
import { parseTask } from "@/github/parse.ts";
import { projectBands, readProject } from "@/github/project.ts";
import { SEARCH_QUERY } from "@/github/queries.ts";

export { mergeTasks } from "@/core/merge.ts";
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

/**
 * readLists reads every source at once and returns one task list per source, in config order. `onLists`, when given,
 * gets the lists read so far each time a band finishes.
 */
export async function readLists(
  github: GitHub,
  config: Config,
  onLists?: (lists: Task[][]) => void,
): Promise<Task[][]> {
  const bands: Task[][][] = config.sources.map(() => []);
  const lists = () => bands.map((source) => source.flat());
  await Promise.all(
    config.sources.map(async (source, index) => {
      for await (const band of readSource(github, config, source)) {
        bands[index]?.push(band);
        onLists?.(lists());
      }
    }),
  );
  return lists();
}

/**
 * collectTasks reads every source at once and merges them in config order. `onBand`, when given, gets the tasks read
 * so far each time a band finishes, so a caller can show the first bands while the rest load.
 */
export async function collectTasks(github: GitHub, config: Config, onBand?: (tasks: Task[]) => void): Promise<Task[]> {
  return mergeTasks(await readLists(github, config, onBand && ((lists) => onBand(mergeTasks(lists)))));
}
