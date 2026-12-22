import { bindingProblem, repoIdProblem, repoRefProblem } from "@/core/scm/check.ts";
import type { BindingRef, GovernedArea, RepoId, RepoRef, Repository } from "@/core/scm/types.ts";

const AREAS: GovernedArea[] = ["work_items", "changes", "definition"];

/** bindingKey is one text for a binding, so that a map can be keyed by it. */
export function bindingKey(b: BindingRef): string {
  return JSON.stringify([b.provider.kind, b.provider.instance, b.id]);
}

/** ReadFailure is why a provider did not give a repository, in terms any provider has. */
export type ReadFailure = "signed_out" | "forbidden" | "rate_limited" | "not_visible" | "legal" | "read_failed";

/**
 * RepositoryIdRead is what a provider says of a work item's repository: its own ID, current name, and when it was
 * created there (ms, or null when it did not say), or why they were not read: `reason` for wboard to act on, and
 * `why` for a log line, in the provider's own terms.
 */
export type RepositoryIdRead =
  | { ok: true; id: string; name: string; providerCreatedAt: number | null }
  | { ok: false; reason: ReadFailure; why: string };

/** RepositoryIdReader reads the repository of a work item as the starting person. It never throws. */
export type RepositoryIdReader = (task: string) => Promise<RepositoryIdRead>;

/** mintRepoId returns a new RepoId. `uuid` is for tests; the default is `crypto.randomUUID()`. The org's object calls it, and until #250 the GitHub `transitionalDirectory` does, for process-local refs. */
export function mintRepoId(uuid: string = crypto.randomUUID()): RepoId {
  const id = `repo_${uuid}`;
  const problem = repoIdProblem(id, "repository");
  if (problem) throw new Error(problem);
  return id as RepoId;
}

/** repositoryProblem refuses a Repository with a bad ID, no bindings, a malformed or duplicate binding, or a governing binding not in its bindings. */
export function repositoryProblem(v: unknown): string | undefined {
  if (typeof v !== "object" || v === null) return "repository is not an object";
  const repo = v as Partial<Repository>;
  const id = repoIdProblem(repo.id, "repository");
  if (id) return id;
  if (!Array.isArray(repo.bindings) || repo.bindings.length === 0) return "repository has no bindings";
  const keys: string[] = [];
  for (const b of repo.bindings as unknown[]) {
    const ref = typeof b === "object" && b !== null ? (b as { ref?: unknown }).ref : undefined;
    const problem = bindingProblem(ref, "repository binding");
    if (problem) return problem;
    keys.push(bindingKey(ref as BindingRef));
  }
  if (new Set(keys).size !== keys.length) return "repository has a duplicate binding";
  for (const area of AREAS) {
    const governing: unknown = repo.governing?.[area];
    if (governing === undefined) return `repository has no governing binding for ${area}`;
    const problem = bindingProblem(governing, `repository governing ${area}`);
    if (problem) return problem;
    if (!keys.includes(bindingKey(governing as BindingRef))) {
      return `repository governs ${area} by a binding it does not have`;
    }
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
