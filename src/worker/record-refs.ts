import { ITEM_KEYS, itemFields, itemFromFields } from "@/core/scm/event-ref.ts";
import { providerRules } from "@/core/scm/naming.ts";
import { recordChangeProblem, recordItemProblem } from "@/core/scm/record-ref.ts";
import type { ChangeRef, RepoId, RepoRef, WorkItemRef } from "@/core/scm/types.ts";
import type { EventDraft } from "@/core/log/types.ts";
import { registeredRepository } from "@/worker/repository-lookup.ts";
import { type NamedRef, namesProblem } from "@/worker/repository-name-check.ts";
import { repositoryInRow } from "@/worker/repository-runs.ts";
import type { SpendSql } from "@/worker/spend.ts";

/*
 * Where a record's repository reference comes from (#250): the row of its own run, never a name or anything a client
 * sends. A record with no row, or whose name the registry never recorded for that repository, is written without one.
 */

/** repoRef is a repository as a reference, through the binding it was first seen by. */
export function repoRef(sql: SpendSql, repo: RepoId | undefined): RepoRef | undefined {
  const binding = repo && registeredRepository(sql, repo)?.bindings[0];
  return binding ? { repo, binding: binding.ref } : undefined;
}

/** runRepoRef is the reference of the repository in a run's own row. */
export function runRepoRef(sql: SpendSql, run: string | null): RepoRef | undefined {
  return run ? repoRef(sql, repositoryInRow(sql, run)) : undefined;
}

/** namesKept is true when a record may hold these references, and logs why when it may not. */
export function namesKept(sql: SpendSql, pairs: readonly NamedRef[], what: string): boolean {
  const problem = namesProblem(sql, pairs);
  if (problem) console.warn(`wboard: a ${what} is written without its repository reference: ${problem}`);
  return !problem;
}

/**
 * nameMoved is true when the registry last saw another repository under this name, and logs why. A seal's evidence and
 * a verdict's pull request are read by name, so what was read may be that one's. A takeover not yet seen can't show.
 */
export function nameMoved(sql: SpendSql, ref: RepoRef, name: string, what: string): boolean {
  const { repositoryKey, provider } = providerRules(ref.binding.provider);
  const key = repositoryKey?.(name);
  const holder = sql
    .exec(
      `SELECT repo_id FROM repository_names WHERE kind = ? AND instance = ? AND name_key = ? ORDER BY seq DESC LIMIT 1`,
      provider.kind,
      provider.instance,
      key ?? "",
    )
    .toArray()[0];
  const moved = !!holder && holder.repo_id !== ref.repo;
  if (moved) console.warn(`wboard: a ${what} is written without its repository reference: ${name} is another's now`);
  return moved;
}

/** itemRef is the work item `name` of a repository, when a record may write it down. A GitHub work item is an issue. */
export function itemRef(repo: RepoRef | undefined, name: string): WorkItemRef | undefined {
  if (!repo) return undefined;
  const ref: WorkItemRef = { repo, kind: "issue", id: name.slice(name.indexOf("#") + 1) };
  return recordItemProblem(ref, name) ? undefined : ref;
}

/** changeRef is the change `name` of a repository, when a record may write it down. */
export function changeRef(repo: RepoRef | undefined, name: string | undefined): ChangeRef | undefined {
  if (!repo || !name) return undefined;
  const ref = { repo, id: name.slice(name.indexOf("#") + 1) };
  return recordChangeProblem(ref, name) ? undefined : ref;
}

/** runFields are the subject fields of a run's event, from its row. */
export function runFields(sql: SpendSql, run: string | null, task: string) {
  return itemFields(itemRef(runRepoRef(sql, run), task));
}

/** keptRefs drops an event's reference fields when the registry doesn't bear them out. No event is refused for them. */
export function keptRefs(sql: SpendSql, draft: EventDraft): EventDraft {
  const ref = itemFromFields(draft.subject);
  const name = draft.subject.work_item;
  if (!ref || !name || namesKept(sql, [{ ref: ref.repo, name }], draft.kind)) return draft;
  const plain = Object.entries(draft.subject).filter(([key]) => !(ITEM_KEYS as readonly string[]).includes(key));
  return { ...draft, subject: Object.fromEntries(plain) as EventDraft["subject"] };
}
