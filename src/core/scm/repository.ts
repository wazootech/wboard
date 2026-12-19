import { repoRefProblem } from "@/core/scm/check.ts";
import type { BindingRef, GovernedArea, RepoId, RepoRef, Repository } from "@/core/scm/types.ts";

const AREAS: GovernedArea[] = ["work_items", "changes", "definition"];

function bindingKey(b: BindingRef): string {
  return JSON.stringify([b.provider.kind, b.provider.instance, b.id]);
}

/** mintRepoId returns a new RepoId. `uuid` is for tests; the default is `crypto.randomUUID()`. Only the org's object calls it. */
export function mintRepoId(uuid: string = crypto.randomUUID()): RepoId {
  return `repo_${uuid}`;
}

/** repositoryProblem refuses a Repository with no bindings, a duplicate binding, or a governing binding not in its bindings. */
export function repositoryProblem(v: unknown): string | undefined {
  const repo = v as Repository;
  if (!Array.isArray(repo?.bindings) || repo.bindings.length === 0) return "repository has no bindings";
  const keys = repo.bindings.map((b) => bindingKey(b.ref));
  if (new Set(keys).size !== keys.length) return "repository has a duplicate binding";
  for (const area of AREAS) {
    const governing = repo.governing?.[area];
    if (!governing) return `repository has no governing binding for ${area}`;
    if (!keys.includes(bindingKey(governing))) return `repository governs ${area} by a binding it does not have`;
  }
  return undefined;
}

/** relocate returns the repository with one binding's locator and URL replaced. Its ID, bindings' IDs and governing are untouched. */
export function relocate(repo: Repository, binding: BindingRef, locator: string, url: string | null): Repository {
  const key = bindingKey(binding);
  if (!repo.bindings.some((b) => bindingKey(b.ref) === key)) throw new Error("repository has no such binding");
  const bindings = repo.bindings.map((b) => (bindingKey(b.ref) === key ? { ...b, locator, url } : b));
  return { ...repo, bindings };
}

/** repoRefOf builds the RepoRef of a repository seen through one of its bindings; it throws when the binding is not one of them. */
export function repoRefOf(repo: Repository, binding: BindingRef): RepoRef {
  const found = repo.bindings.find((b) => bindingKey(b.ref) === bindingKey(binding));
  if (!found) throw new Error("repository has no such binding");
  const ref: RepoRef = {
    repo: repo.id,
    binding: { provider: { ...found.ref.provider }, id: found.ref.id },
  };
  const problem = repoRefProblem(ref);
  if (problem) throw new Error(problem);
  return ref;
}
