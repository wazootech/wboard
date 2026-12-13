import type { Config, ProjectSource, SearchSource, Source } from "@/config/types.ts";
import type { Task } from "@/core/task.ts";
import type { GitHub } from "@/github/client.ts";
import { nodes, parseTask } from "@/github/parse.ts";
import { PROJECT_QUERY, SEARCH_QUERY } from "@/github/queries.ts";

const PAGE = 100;

type Page = { items: unknown; pageInfo: unknown };

/** paginate reads pages until `limit` items or the last page. */
async function paginate(limit: number, read: (first: number, after?: string) => Promise<Page>): Promise<unknown[]> {
  const items: unknown[] = [];
  let after: string | undefined;
  while (items.length < limit) {
    const page = await read(Math.min(PAGE, limit - items.length), after);
    const list = (page.items as { nodes?: unknown })?.nodes;
    if (Array.isArray(list)) items.push(...list);
    const info = page.pageInfo as { hasNextPage?: unknown; endCursor?: unknown } | undefined;
    if (info?.hasNextPage !== true || typeof info.endCursor !== "string") break;
    after = info.endCursor;
  }
  return items;
}

async function search(github: GitHub, source: SearchSource): Promise<Task[]> {
  const items = await paginate(source.limit, async (first, after) => {
    const data = (await github.graphql(SEARCH_QUERY, { q: source.search, first, after })) as {
      search?: { nodes?: unknown; pageInfo?: unknown };
    };
    return { items: data?.search, pageInfo: data?.search?.pageInfo };
  });
  return items.flatMap((item) => parseTask(item) ?? []);
}

const selectName = (value: unknown): string | undefined => {
  const name = (value as { name?: unknown } | null)?.name;
  return typeof name === "string" ? name : undefined;
};

/**
 * statusQuery is GitHub's project filter for a Status list, such as `"Status":"Todo","In Progress"`, so `limit` counts
 * only matching items. Quotes inside names are dropped, since the filter syntax cannot escape them.
 */
export function statusQuery(field: string, status: string[]): string | undefined {
  if (status.length === 0) return undefined;
  const quote = (name: string) => `"${name.replaceAll('"', "")}"`;
  return `${quote(field)}:${status.map(quote).join(",")}`;
}

async function project(github: GitHub, config: Config, source: ProjectSource): Promise<Task[]> {
  const query = statusQuery(config.fields.status, source.status);
  const variables = { org: config.org, number: source.project, query, ...config.fields };
  const items = await paginate(source.limit, async (first, after) => {
    const data = (await github.graphql(PROJECT_QUERY, { ...variables, first, after })) as {
      organization?: { projectV2?: { items?: { pageInfo?: unknown } } };
    };
    const connection = data?.organization?.projectV2?.items;
    return { items: connection, pageInfo: connection?.pageInfo };
  });
  // GitHub already filtered by Status; checking again keeps the board right if a filter ever matches loosely.
  const wanted = new Set(source.status.map((name) => name.toLowerCase()));
  return nodes({ nodes: items }).flatMap((item) => {
    const status = selectName(item.status);
    if (wanted.size > 0 && !wanted.has((status ?? "").toLowerCase())) return [];
    return parseTask(item.content, { status, priority: selectName(item.priority) }) ?? [];
  });
}

/** readSource reads every task one source lists. */
export function readSource(github: GitHub, config: Config, source: Source): Promise<Task[]> {
  return "search" in source ? search(github, source) : project(github, config, source);
}

/** collectTasks reads every source and merges them. A task listed twice keeps the first copy, filling in project fields. */
export async function collectTasks(github: GitHub, config: Config): Promise<Task[]> {
  const lists = await Promise.all(config.sources.map((source) => readSource(github, config, source)));
  const byId = new Map<string, Task>();
  for (const task of lists.flat()) {
    const seen = byId.get(task.id);
    if (!seen) byId.set(task.id, task);
    else byId.set(task.id, { ...seen, status: seen.status ?? task.status, priority: seen.priority ?? task.priority });
  }
  return [...byId.values()];
}
