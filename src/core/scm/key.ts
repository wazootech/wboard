import { canonicalize } from "@/core/log/canonical.ts";
import type { Canonical } from "@/core/log/canonical.ts";
import {
  changeRefProblem,
  linkedIdentityRefProblem,
  repoRefProblem,
  revisionRefProblem,
  workItemRefProblem,
} from "@/core/scm/check.ts";
import type { ChangeRef, LinkedIdentityRef, RepoRef, RevisionRef, WorkItemRef } from "@/core/scm/types.ts";

/** RefKind tags a reference type so two types never share a key. */
export type RefKind = "repo" | "work_item" | "change" | "revision" | "identity";

/** RefOf maps a RefKind to its reference type. */
export interface RefOf {
  repo: RepoRef;
  work_item: WorkItemRef;
  change: ChangeRef;
  revision: RevisionRef;
  identity: LinkedIdentityRef;
}

const PROBLEMS: Record<RefKind, (v: unknown) => string | undefined> = {
  repo: repoRefProblem,
  work_item: workItemRefProblem,
  change: changeRefProblem,
  revision: revisionRefProblem,
  identity: linkedIdentityRefProblem,
};

/** refKey is the canonical string of a reference: `canonicalize({ t: kind, ...ref })`. It is the only key any record uses. */
export function refKey<K extends RefKind>(kind: K, ref: RefOf[K]): string {
  const problem = PROBLEMS[kind](ref);
  if (problem) throw new Error(problem);
  return canonicalize({ t: kind, ...ref } as unknown as Canonical);
}

/** sameRef says whether two references of one kind are the same thing: their keys are equal. */
export function sameRef<K extends RefKind>(kind: K, a: RefOf[K], b: RefOf[K]): boolean {
  return refKey(kind, a) === refKey(kind, b);
}

/** sameRepository says whether two RepoRefs name one canonical repository, whichever binding each came through. */
export function sameRepository(a: RepoRef, b: RepoRef): boolean {
  const problem = repoRefProblem(a) ?? repoRefProblem(b);
  if (problem) throw new Error(problem);
  return a.repo === b.repo;
}
