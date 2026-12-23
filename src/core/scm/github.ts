import { workItemRefProblem } from "@/core/scm/check.ts";
import type { ProviderRules } from "@/core/scm/naming.ts";
import type { ProfileId } from "@/core/profile.ts";
import type { LinkedIdentityRef, ProviderRef, RepoRef, WorkItemKind, WorkItemRef } from "@/core/scm/types.ts";
import { parseTaskId } from "@/core/task.ts";

/** GITHUB is the provider every v1 record uses. */
export const GITHUB: ProviderRef = { kind: "github", instance: "github.com" };

/**
 * githubIdentity is a GitHub account as a linked identity. The numeric account ID becomes the provider-scoped `account`;
 * the login is never part of it.
 */
export const githubIdentity = (profile: ProfileId, userId: number): LinkedIdentityRef => ({
  profile,
  provider: GITHUB,
  account: String(userId),
});

/** githubUrl is the web address of `path` on GitHub, such as `owner/repo`. */
export const githubUrl = (path: string): string => `https://${GITHUB.instance}/${path}`;

/** githubNameKey is the form GitHub compares names in: it ignores case. */
const githubNameKey = (name: string): string => name.toLowerCase();

/** GITHUB_RULES are GitHub's rules for names and dates. It states a creation time in whole seconds. */
export const GITHUB_RULES: ProviderRules = {
  provider: GITHUB,
  label: "GitHub",
  isName: (name) => typeof name === "string" && name.length <= 200 && /^[^/\s]+\/[^/\s]+$/.test(name),
  nameKey: githubNameKey,
  latestCreation: (stated) => Math.floor(stated / 1000) * 1000 + 999,
  namesItem: (name, id) => name.endsWith(`#${id}`),
  // Issues and pull requests share one numbering, and a record holds only the name, so every work item is an issue.
  itemKind: () => "issue",
  repositoryKey: (text) => repositoryName(text) ?? referenceName(text),
};

const OWNER_REPO = String.raw`([a-z0-9][a-z0-9-]*\/(?!\.{1,2}(?![a-z0-9._-]))[a-z0-9._-]+)`;
const BARE = new RegExp(`^${OWNER_REPO}$`, "i");
const REFERENCE = [
  new RegExp(String.raw`^(?:[a-z]+:)?${OWNER_REPO}#\d+(?:@\d+)?$`, "i"),
  new RegExp(String.raw`^https://github\.com/${OWNER_REPO}/(?:pull|issues)/\d+(?:[/?#].*)?$`, "i"),
];

/** referenceName is the name key of the `owner/repo` in an old record's work item or pull request reference. */
export function referenceName(text: string): string | undefined {
  for (const form of REFERENCE) {
    const name = form.exec(text)?.[1];
    if (name) return githubNameKey(name);
  }
  return undefined;
}

/** repositoryName is the name key of a field that holds a bare `owner/repo`, or undefined when it holds none. */
export function repositoryName(text: string): string | undefined {
  const name = BARE.exec(text)?.[1];
  return name === undefined ? undefined : githubNameKey(name);
}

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
