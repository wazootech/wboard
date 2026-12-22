import { workItemRefProblem } from "@/core/scm/check.ts";
import type { ProviderRef, RepoRef, WorkItemKind, WorkItemRef } from "@/core/scm/types.ts";
import { parseTaskId } from "@/core/task.ts";

/** GITHUB is the provider every v1 record uses. */
export const GITHUB: ProviderRef = { kind: "github", instance: "github.com" };

/** githubUrl is the web address of `path` on GitHub, such as `owner/repo`. */
export const githubUrl = (path: string): string => `https://${GITHUB.instance}/${path}`;

/** RepoLookup finds the RepoRef bound to a lower-case `owner/repo` locator, or undefined when this board has none. */
export type RepoLookup = (locator: string) => RepoRef | undefined;

/** GithubRefResult is a WorkItemRef or the reason none could be made. */
export type GithubRefResult = { ok: true; ref: WorkItemRef } | { ok: false; reason: string };

/** githubWorkItem turns CLI shorthand `owner/repo#123` into a canonical WorkItemRef. It never throws on bad input. */
export function githubWorkItem(text: string, kind: WorkItemKind, lookup: RepoLookup): GithubRefResult {
  const parsed = parseTaskId(text);
  if (!parsed) return { ok: false, reason: "not an owner/repo#number reference" };
  const locator = `${parsed.owner}/${parsed.repo}`;
  const repo = lookup(locator);
  if (!repo) return { ok: false, reason: `no repository bound to ${locator} on this board` };
  const provider = repo.binding?.provider;
  if (provider?.kind !== GITHUB.kind || provider.instance !== GITHUB.instance) {
    return { ok: false, reason: `${locator} is not bound to GitHub` };
  }
  const ref: WorkItemRef = { repo, kind, id: String(parsed.number) };
  const problem = workItemRefProblem(ref);
  return problem ? { ok: false, reason: problem } : { ok: true, ref };
}

/** BareReference is what an old record's `owner/repo#123` stands for. */
export interface BareReference {
  provider: ProviderRef;
  /** name is `owner/repo` as this provider compares names. */
  name: string;
  /** stored matches, with SQL `LIKE`, the bare references of the same item under any name. */
  stored: string;
}

/**
 * bareReference reads a reference as old records hold it, which names no provider and no item kind. Those are rules
 * about our GitHub records, and they are here only: it is a github.com one, names ignore case, and an issue and a pull
 * request share one numbering, so the number alone says which item.
 */
export function bareReference(text: string): BareReference | undefined {
  const parsed = parseTaskId(text);
  if (!parsed) return undefined;
  return { provider: GITHUB, name: `${parsed.owner}/${parsed.repo}`, stored: `%#${parsed.number}` };
}

/** renamed says whether two bare references hold different repository names, spelling aside. */
export const renamed = (a: string, b: string): boolean => bareReference(a)?.name !== bareReference(b)?.name;
