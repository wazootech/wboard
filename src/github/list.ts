import type { ProjectSource, Source } from "@/config/types.ts";
import { CapabilityError } from "@/core/scm/capability.ts";
import type { SourceReader } from "@/core/scm/provider.ts";
import type { SourceEvent } from "@/core/scm/view.ts";
import type { Task } from "@/core/task.ts";
import { readChanged } from "@/github/project.ts";
import { readSource } from "@/github/sources.ts";
import { repoOf, views, type ListDeps } from "@/github/view.ts";
import { Said } from "@/core/scm/transient.ts";

export type { ListDeps };

/** count parses a cursor or scope that must be a plain non-negative integer. */
function count(text: string, what: string): number {
  if (!/^\d+$/.test(text)) throw new Said(`${what} is not a number: ${JSON.stringify(text)}`);
  return Number(text);
}

/** projectOf returns a project source, and refuses a search source, which has no changed-since read. */
function projectOf(source: Source, what: string): ProjectSource {
  if (!("project" in source))
    throw new CapabilityError("events", `a search source has no ${what}; only project sources do`);
  return source;
}

/**
 * githubListWorkItems lists one configured source: `scope` is its index in `config.sources`, as a string. The cursor
 * is an offset into the source's items, in scope first and then (on a changed-since read) those that left it. Each page
 * reads the source again, so a list that changes between pages can skip or repeat an item. Nothing lists through this
 * yet; a caller that needs every item needs a cursor that names an item (#365).
 */
export function githubListWorkItems(deps: ListDeps): SourceReader["listWorkItems"] {
  return async (query, after) => {
    const offset = after === null ? 0 : count(after, "the list cursor");
    const source = deps.config.sources[count(query.scope, "the scope")];
    if (!source) throw new Said(`no source ${query.scope} in the config`);
    const since = query.changedSince;
    const fresh: Task[] = [];
    let gone: Task[] = [];
    if (since !== null) {
      const project = projectOf(source, "changed-since read");
      const changed = await readChanged(deps.github, deps.config, project, since, Infinity);
      const recent = changed.items.filter((item) => item.at >= since);
      fresh.push(...recent.filter((item) => item.wanted).map((item) => item.task));
      gone = recent.filter((item) => !item.wanted).map((item) => item.task);
    } else {
      for await (const band of readSource(deps.github, deps.config, source)) fresh.push(...band);
    }
    const items = [...(await views(deps, fresh, true)), ...(await views(deps, gone, false))];
    const end = offset + query.limit;
    return { items: items.slice(offset, end), next: end < items.length ? String(end) : null };
  };
}

/** OVERLAP is how far a caught-up cursor trails the local clock, in ms: GitHub's times and indexing lag the clock. */
const OVERLAP = 60_000;

/**
 * githubPollEvents reports project items changed since the cursor, which is a time in ms as a string (null reads from
 * the start). Every changed item is read. A search source has no changed-since read, so it throws CapabilityError.
 * `next` is never null: it is always a resume point, and it trails the clock by a minute, so a caught-up caller sees
 * the last minute again: it drops repeats by the stable `source` key and stops on a page with nothing new. A page
 * goes over `limit` rather than end inside the last minute or between tied times, so the cursor can always resume it.
 */
export function githubPollEvents(deps: ListDeps): SourceReader["pollEvents"] {
  return async (after, limit) => {
    const since = after === null ? 0 : count(after, "the events cursor");
    const started = Date.now();
    // One event per item: it is removed only when no source keeps it.
    const byItem = new Map<string, { task: Task; at: number; kept: boolean }>();
    for (const source of deps.config.sources) {
      const changed = await readChanged(deps.github, deps.config, projectOf(source, "events"), since, Infinity);
      for (const { task, at, wanted } of changed.items) {
        if (at < since) continue;
        const known = byItem.get(task.id);
        byItem.set(task.id, { task, at: Math.max(at, known?.at ?? 0), kept: wanted || (known?.kept ?? false) });
      }
    }
    // An item another source still lists is kept, even when that source's item did not change since the cursor.
    const dropped = [...byItem.values()].filter((entry) => !entry.kept);
    if (dropped.length > 0 && deps.config.sources.length > 1) {
      const listed = new Set<string>();
      for (const source of deps.config.sources) {
        for await (const band of readSource(deps.github, deps.config, source)) band.forEach((t) => listed.add(t.id));
      }
      for (const entry of dropped) entry.kept = listed.has(entry.task.id);
    }
    const events: SourceEvent[] = [];
    for (const { task, at, kept } of byItem.values()) {
      const repo = await repoOf(deps, task);
      if (!repo) continue;
      const kind = task.kind === "pr" ? "change" : "issue";
      const subject = { repo, kind, id: String(task.number) } as const;
      events.push({ source: `${task.id}@${at}`, at, subject, removed: !kept });
    }
    events.sort((a, b) => a.at - b.at || (a.source < b.source ? -1 : 1));
    // The cursor cannot pass `floor`, and tied times cannot be split, so such a page takes the rest too.
    const floor = started - OVERLAP;
    let end = Math.min(limit, events.length);
    while (end < events.length && (events[end]?.at === events[end - 1]?.at || (events[end - 1]?.at ?? 0) >= floor))
      end++;
    const page = events.slice(0, end);
    const last = page.at(-1);
    const next = end < events.length && last ? Math.max(since, last.at + 1) : Math.max(since, floor);
    return { items: page, next: String(next) };
  };
}
