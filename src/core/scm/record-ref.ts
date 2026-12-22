import { storableRepoRefProblem, workItemRefProblem, changeRefProblem } from "@/core/scm/check.ts";
import { refKey } from "@/core/scm/key.ts";
import type { ChangeRef, RepoRef, WorkItemRef } from "@/core/scm/types.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";

/**
 * A record that names `owner/repo#n` may also hold a reference. These checks are what a hash cannot make: the
 * reference may be written down, and its item number is the record's. Whether the name belongs to the reference's
 * repository takes the registry, so the writer of the reference checks that.
 */
function disagrees(id: string, name: string): string | undefined {
  return name.endsWith(`#${id}`) ? undefined : "the reference names another item than the record does";
}

/** recordItemProblem refuses a work item reference that may not be written on a record naming `name`. */
export function recordItemProblem(ref: unknown, name: string): string | undefined {
  const problem = workItemRefProblem(ref) ?? storableRepoRefProblem((ref as WorkItemRef).repo);
  return problem ?? disagrees((ref as WorkItemRef).id, name);
}

/** recordChangeProblem refuses a change reference that may not be written on a record naming `name`. */
export function recordChangeProblem(ref: unknown, name: string | undefined): string | undefined {
  const problem = changeRefProblem(ref) ?? storableRepoRefProblem((ref as ChangeRef).repo);
  return problem ?? disagrees((ref as ChangeRef).id, name ?? "");
}

/** verdictRefsHold is true when each reference a verdict holds may be written on it. */
export function verdictRefsHold({ workItemRef, changeRef, workItem, pullRequest }: VerdictRecord): boolean {
  if (workItemRef !== undefined && recordItemProblem(workItemRef, workItem)) return false;
  return changeRef === undefined || !recordChangeProblem(changeRef, pullRequest);
}

/** recordScopesProblem refuses repository references that are not one storable reference for each named scope. */
export function recordScopesProblem(refs: unknown, names: readonly string[]): string | undefined {
  if (!Array.isArray(refs) || refs.length !== names.length) return "one repository reference for each scope";
  return refs.map((ref: RepoRef) => storableRepoRefProblem(ref)).find((problem) => problem !== undefined);
}

/** workItemKey is what an event's subject adds for the reference a record holds: nothing when it holds none. */
export function workItemKey(ref: WorkItemRef | undefined): { work_item_ref?: string } {
  return ref === undefined ? {} : { work_item_ref: refKey("work_item", ref) };
}

/** workItemKeyProblem refuses an event's `work_item_ref` that is not the canonical key of the item it names. */
export function workItemKeyProblem(key: unknown, name: string | null): string | undefined {
  if (typeof key !== "string" || name === null) return "a work item reference needs a work item beside it";
  let parsed: { t?: unknown } & Partial<WorkItemRef>;
  try {
    parsed = JSON.parse(key) as typeof parsed;
  } catch {
    return "a work item reference is its canonical key";
  }
  const { t, ...ref } = parsed ?? {};
  if (t !== "work_item") return "a work item reference is its canonical key";
  const problem = recordItemProblem(ref, name);
  if (problem) return problem;
  return refKey("work_item", ref as WorkItemRef) === key ? undefined : "a work item reference is its canonical key";
}
