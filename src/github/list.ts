import type { Config } from "@/config/types.ts";
import type { RepoDirectory } from "@/core/scm/directory.ts";
import { absentOf, presentOf, unknownOf } from "@/core/scm/fact.ts";
import type { SourceReader } from "@/core/scm/provider.ts";
import type { ChangeSummary, ItemState, SourceEvent, WorkItemView } from "@/core/scm/view.ts";
import type { RepoRef } from "@/core/scm/types.ts";
import type { Checks, Review, Task } from "@/core/task.ts";
import type { GitHub } from "@/github/client.ts";
import { readChanged } from "@/github/project.ts";
import { readSource } from "@/github/sources.ts";

/** ListDeps is what listing and polling read through: a GraphQL client, the config's sources, and a repo directory. */
export interface ListDeps {
  github: GitHub;
  config: Config;
  directory: RepoDirectory;
}

const CHECKS: Record<Checks, "passed" | "pending" | "failed"> = {
  success: "passed",
  pending: "pending",
  failure: "failed",
};
const REVIEWS: Record<Review, "approved" | "changes_requested" | "required"> = {
  approved: "approved",
  changes: "changes_requested",
  required: "required",
};

function changeOf(task: Task, repo: RepoRef): ChangeSummary | null {
  const pull = task.pull;
  // A closing pull request may live in another repository; only this one's own pulls are named here.
  if (!pull?.head || !pull.url.toLowerCase().includes(`/${task.repo.toLowerCase()}/pull/`)) return null;
  const checks = pull.checks ? presentOf(CHECKS[pull.checks]) : absentOf<"passed">("no checks, or all cancelled");
  const review = pull.review ? presentOf(REVIEWS[pull.review]) : absentOf<"approved">("no review decision");
  return {
    ref: { ref: { repo, id: String(pull.number) }, locator: `${task.repo}#${pull.number}`, url: pull.url },
    status: pull.state satisfies ItemState,
    draft: pull.draft,
    evaluation: {
      at: { repo, id: pull.head },
      checks,
      review,
      mergeable: unknownOf("not read on the list path"),
      requested: pull.reviewers ?? [],
    },
    messages: [],
  };
}

function viewOf(task: Task, repo: RepoRef, inScope: boolean): WorkItemView {
  const fields: Record<string, string> = {};
  if (task.status) fields.Status = task.status;
  if (task.priority) fields.Priority = task.priority;
  return {
    ref: {
      ref: { repo, kind: task.kind === "pr" ? "change" : "issue", id: String(task.number) },
      locator: task.id,
      url: task.url,
    },
    title: task.title,
    state: task.state,
    // An assignee GitHub gave no numeric ID for is left out: an account is never a login.
    assignees: task.assignees.flatMap((handle, i) => {
      const account = task.assigneeIds?.[i];
      return account ? [{ account, handle: handle.toLowerCase() }] : [];
    }),
    labels: task.labels,
    fields,
    updatedAt: task.updatedAt,
    change: changeOf(task, repo),
    inScope,
  };
}

async function views(deps: ListDeps, tasks: Task[], inScope: boolean): Promise<WorkItemView[]> {
  const found = await Promise.all(
    tasks.map(async (task) => {
      const repo = await deps.directory.resolve(task.repo);
      return repo ? [viewOf(task, repo, inScope)] : [];
    }),
  );
  return found.flat();
}

/** githubListWorkItems lists one configured source: `scope` is its index in `config.sources`, as a string. */
export function githubListWorkItems(deps: ListDeps): SourceReader["listWorkItems"] {
  return async (query, after) => {
    // One call reads a source whole, so any cursor means the pages are already spent.
    if (after !== null) return { items: [], next: null };
    const source = deps.config.sources[Number(query.scope)];
    if (!source) throw new Error(`no source ${query.scope} in the config`);
    const since = query.changedSince;
    const kept: Task[] = [];
    let gone: Task[] = [];
    if (since !== null && "project" in source) {
      const changed = await readChanged(deps.github, deps.config, source, since);
      kept.push(...changed.keep);
      gone = changed.gone;
    } else {
      for await (const band of readSource(deps.github, deps.config, source)) kept.push(...band);
    }
    const fresh = since === null ? kept : kept.filter((task) => Date.parse(task.updatedAt) >= since);
    const items = [...(await views(deps, fresh, true)), ...(await views(deps, gone, false))];
    return { items: items.slice(0, query.limit), next: null };
  };
}

/**
 * githubPollEvents reports project items changed since the cursor, which is a time in ms as a string (null reads from
 * the start). Search sources have no changed-since read and are not polled.
 */
export function githubPollEvents(deps: ListDeps): SourceReader["pollEvents"] {
  return async (after, limit) => {
    const since = after === null ? 0 : Number(after);
    if (!Number.isFinite(since) || since < 0) throw new Error("the events cursor is not a time");
    const started = Date.now();
    const seen = new Map<string, SourceEvent>();
    for (const source of deps.config.sources) {
      if (!("project" in source)) continue;
      const changed = await readChanged(deps.github, deps.config, source, since);
      const sides: [Task[], boolean][] = [
        [changed.keep, false],
        [changed.gone, true],
      ];
      for (const [tasks, removed] of sides) {
        for (const task of tasks) {
          const at = Date.parse(task.updatedAt);
          const repo = await deps.directory.resolve(task.repo);
          if (!repo || !(at >= since)) continue;
          const kind = task.kind === "pr" ? "change" : "issue";
          const subject = { repo, kind, id: String(task.number) } as const;
          seen.set(`${task.id}@${task.updatedAt}`, { source: `${task.id}@${task.updatedAt}`, at, subject, removed });
        }
      }
    }
    const events = [...seen.values()].sort((a, b) => a.at - b.at);
    const page = events.slice(0, limit);
    // A full page leaves a rest: resume at the last event's time (the cursor is inclusive, and sources are unique).
    const last = page.at(-1);
    const next = events.length > limit && last ? last.at : started;
    return { items: page, next: String(next) };
  };
}
