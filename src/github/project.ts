import type { Config, ProjectSource } from "@/config/types.ts";
import type { Task } from "@/core/task.ts";
import type { GitHub } from "@/github/client.ts";
import { paginate } from "@/github/paginate.ts";
import { nodes, parseTask } from "@/github/parse.ts";
import { PROJECT_QUERY } from "@/github/queries.ts";

/**
 * fieldQuery is GitHub's project filter for one field's values, such as `"Status":"Todo","In Progress"`, or with
 * `exclude`, every item without those values, including items with none. Quotes inside names are dropped, since the
 * filter syntax cannot escape them.
 */
export function fieldQuery(field: string, values: string[], exclude = false): string | undefined {
  if (values.length === 0) return undefined;
  const quote = (name: string) => `"${name.replaceAll('"', "")}"`;
  return `${exclude ? "-" : ""}${quote(field)}:${values.map(quote).join(",")}`;
}

/** statusQuery is the filter for a Status list, so `limit` counts only matching items. */
export const statusQuery = (field: string, status: string[]): string | undefined => fieldQuery(field, status);

/**
 * projectBands are the filters a project source reads, in order: with `first:`, the items with those Priority values,
 * then every other matching item; without it, one band of every matching item.
 */
export function projectBands(config: Config, source: ProjectSource): (string | undefined)[] {
  const status = statusQuery(config.fields.status, source.status);
  const first = source.first ?? [];
  if (first.length === 0) return [status];
  const both = (priority: string | undefined) => [status, priority].filter(Boolean).join(" ");
  const priority = config.fields.priority;
  return [both(fieldQuery(priority, first)), both(fieldQuery(priority, first, true))];
}

const selectName = (value: unknown): string | undefined => {
  const name = (value as { name?: unknown } | null)?.name;
  return typeof name === "string" ? name : undefined;
};

/** ProjectItem is one project item as read: its task, and whether its Status is one the source keeps. */
interface ProjectItem {
  task: Task;
  wanted: boolean;
}

async function readItems(
  github: GitHub,
  config: Config,
  source: ProjectSource,
  query: string | undefined,
  limit: number,
): Promise<ProjectItem[]> {
  const variables = { org: config.org, number: source.project, query, ...config.fields };
  const items = await paginate(limit, async (first, after) => {
    const data = (await github.graphql(PROJECT_QUERY, { ...variables, first, after })) as {
      organization?: { projectV2?: { items?: { pageInfo?: unknown } } };
    };
    const connection = data?.organization?.projectV2?.items;
    return { items: connection, pageInfo: connection?.pageInfo };
  });
  const wanted = new Set(source.status.map((name) => name.toLowerCase()));
  return nodes({ nodes: items }).flatMap((item) => {
    const status = selectName(item.status);
    const task = parseTask(item.content, { status, priority: selectName(item.priority) });
    return task ? [{ task, wanted: wanted.size === 0 || wanted.has((status ?? "").toLowerCase()) }] : [];
  });
}

/** readProject reads up to `limit` of a project's items that match `query`, as tasks. */
export async function readProject(
  github: GitHub,
  config: Config,
  source: ProjectSource,
  query: string | undefined,
  limit: number,
): Promise<Task[]> {
  // GitHub already filtered by Status; checking again keeps the board right if a filter ever matches loosely.
  const items = await readItems(github, config, source, query, limit);
  return items.flatMap((item) => (item.wanted ? [item.task] : []));
}

/** Changed is what changed on a project since a time: tasks the source keeps, and IDs of tasks it no longer keeps. */
export interface Changed {
  keep: Task[];
  drop: string[];
  /** gone are the dropped tasks themselves, so a caller can tell an issue from a pull request. */
  gone: Task[];
}

const DAY = 24 * 60 * 60_000;

/**
 * readChanged reads a project's items updated since `since`. GitHub's `updated:` filter takes only a date, so it asks
 * from the day before, which is at most a page or two of extra items.
 */
export async function readChanged(
  github: GitHub,
  config: Config,
  source: ProjectSource,
  since: number,
): Promise<Changed> {
  const day = new Date(since - DAY).toISOString().slice(0, 10);
  const items = await readItems(github, config, source, `updated:>=${day}`, source.limit);
  return {
    keep: items.flatMap((item) => (item.wanted ? [item.task] : [])),
    drop: items.flatMap((item) => (item.wanted ? [] : [item.task.id])),
    gone: items.flatMap((item) => (item.wanted ? [] : [item.task])),
  };
}
