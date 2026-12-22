import type { Config } from "@/config/types.ts";
import type { RepoDirectory } from "@/core/scm/directory.ts";
import { absentOf, presentOf, unknownOf } from "@/core/scm/fact.ts";
import type { ChangeSummary, ItemState, WorkItemView } from "@/core/scm/view.ts";
import type { RepoRef } from "@/core/scm/types.ts";
import type { Checks, Review, Task } from "@/core/task.ts";
import type { GitHub } from "@/github/client.ts";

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

/**
 * changeOf is a task's pull request as a change summary. Its `messages` are empty: a Task keeps only the session links
 * read from them, so whoever first lists through the provider must carry the messages, or those links are lost (#365).
 */
async function changeOf(task: Task, deps: ListDeps): Promise<ChangeSummary | null> {
  const pull = task.pull;
  if (!pull?.head) return null;
  // The closing pull request may live in another repository: resolve its own repository from its URL.
  const locator = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/\d+/i.exec(pull.url)?.[1];
  const repo = locator ? await deps.directory.resolve(locator) : undefined;
  if (!repo || !locator) return null;
  const checks = pull.checks ? presentOf(CHECKS[pull.checks]) : absentOf<"passed">("no checks, or all cancelled");
  const review = pull.review ? presentOf(REVIEWS[pull.review]) : absentOf<"approved">("no review decision");
  return {
    ref: { ref: { repo, id: String(pull.number) }, locator: `${locator}#${pull.number}`, url: pull.url },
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

async function viewOf(task: Task, repo: RepoRef, inScope: boolean, deps: ListDeps): Promise<WorkItemView> {
  const fields: Record<string, string> = {};
  if (task.status) fields[deps.config.fields.status] = task.status;
  if (task.priority) fields[deps.config.fields.priority] = task.priority;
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
    change: await changeOf(task, deps),
    inScope,
  };
}

/** repoOf resolves a task's repository, refusing a directory entry whose binding is not the repository GitHub named. */
export async function repoOf(deps: ListDeps, task: Task): Promise<RepoRef | undefined> {
  const repo = await deps.directory.resolve(task.repo);
  if (!repo || (task.repoId !== undefined && repo.binding.id !== task.repoId)) return undefined;
  return repo;
}

/** views makes a view of each task whose repository the directory knows. */
export async function views(deps: ListDeps, tasks: Task[], inScope: boolean): Promise<WorkItemView[]> {
  const found = await Promise.all(
    tasks.map(async (task) => {
      const repo = await repoOf(deps, task);
      return repo ? [await viewOf(task, repo, inScope, deps)] : [];
    }),
  );
  return found.flat();
}
