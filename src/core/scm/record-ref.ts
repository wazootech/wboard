import { storableRepoRefProblem, workItemRefProblem, changeRefProblem } from "@/core/scm/check.ts";
import { providerRules } from "@/core/scm/naming.ts";
import type { ChangeRef, RepoRef, WorkItemRef } from "@/core/scm/types.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";

/**
 * A record that names `owner/repo#n` may also hold a reference. These checks are what a hash cannot make: the
 * reference may be written down, and by its provider's rule it names the record's item. Whether the name belongs to the reference's
 * repository takes the registry, so the writer of the reference checks that.
 */
function disagrees({ repo, id }: ChangeRef, name: string): string | undefined {
  const { namesItem, label } = providerRules(repo.binding.provider);
  // A provider with no rule is refused: nothing here can tell that the name is the reference's item.
  if (!namesItem) return `wboard has no rule for how ${label} names an item`;
  return namesItem(name, id) ? undefined : "the reference names another item than the record does";
}

function otherKind({ repo, kind }: WorkItemRef, name: string): string | undefined {
  const { itemKind, label } = providerRules(repo.binding.provider);
  if (!itemKind) return `wboard has no rule for the kind of a ${label} item`;
  return itemKind(name) === kind ? undefined : `a record's ${label} work item is of kind ${itemKind(name)}`;
}

/** recordItemProblem refuses a work item reference that may not be written on a record naming `name`. */
export function recordItemProblem(ref: unknown, name: string): string | undefined {
  const problem = workItemRefProblem(ref) ?? storableRepoRefProblem((ref as WorkItemRef).repo);
  return problem ?? disagrees(ref as WorkItemRef, name) ?? otherKind(ref as WorkItemRef, name);
}

/** recordChangeProblem refuses a change reference that may not be written on a record naming `name`. */
export function recordChangeProblem(ref: unknown, name: string | undefined): string | undefined {
  const problem = changeRefProblem(ref) ?? storableRepoRefProblem((ref as ChangeRef).repo);
  return problem ?? disagrees(ref as ChangeRef, name ?? "");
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
