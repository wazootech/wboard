import type { ProfileId } from "@/core/profile.ts";

/** ProviderRef names one provider instance. Every durable source-control reference carries one. */
export interface ProviderRef {
  /** kind is the provider family, a lower-case slug such as `github`. v1 writes only `github`. */
  kind: string;
  /** instance is the lower-case host, such as `github.com`, so two hosts of one kind differ. */
  instance: string;
}

/** RepoId is a wboard-minted repository key, `repo_<uuid>`, unique within one org like a ProfileId. Never a name. */
export type RepoId = `repo_${string}`;

/** BindingRef names one provider's copy of a repository. It is the provider's own ID, not a name. */
export interface BindingRef {
  provider: ProviderRef;
  /** id is the provider-scoped repository ID, opaque and case-sensitive. GitHub: the numeric `id` as a string. */
  id: string;
}

/** RepoRef is how a durable record names a repository: the canonical ID and the binding it was seen through. */
export interface RepoRef {
  repo: RepoId;
  binding: BindingRef;
}

/** WorkItemKind says what an item is without assuming one numbering: issue-like or change-request-like. */
export type WorkItemKind = "issue" | "change";

/** WorkItemRef names an issue or a change request. `id` is unique per (repository, kind), not per repository. */
export interface WorkItemRef {
  repo: RepoRef;
  kind: WorkItemKind;
  /** id is the provider-scoped item ID, opaque. GitHub: the issue or pull request number as a string. */
  id: string;
}

/** ChangeRef names one change under evaluation: a GitHub pull request, a GitLab merge request, an Entire Trail. */
export interface ChangeRef {
  repo: RepoRef;
  /** id is the provider-scoped change ID. For a change-kind work item it equals that item's `id`. */
  id: string;
}

/** RevisionRef names one revision. `id` is opaque: a Git SHA is one provider's revision ID, not a wboard primitive. */
export interface RevisionRef {
  repo: RepoRef;
  id: string;
}

/** ChangeState pins a change at the revisions and patch a record was about. It is a value, not an identity. */
export interface ChangeState {
  change: ChangeRef;
  base: RevisionRef;
  head: RevisionRef;
  /** patch is the provider's or wboard's patch identity (such as `wbdiff-v1:sha256:<hex>`, #199); null when unknown. */
  patch: string | null;
}

/** LinkedIdentityRef is a person's account on a provider, linked to a profile. It generalizes `github-profile:<id>`. */
export interface LinkedIdentityRef {
  profile: ProfileId;
  provider: ProviderRef;
  /** account is the provider-scoped account ID, opaque. GitHub: the numeric account ID as a string; never the login. */
  account: string;
}

/** Located pairs a reference with its display pointer. The pointer is evidence for a person and is never read back. */
export interface Located<R> {
  ref: R;
  /** locator is the human name, such as `owner/repo#123`. */
  locator: string;
  /** url is where to look, or null. */
  url: string | null;
}

/** GovernedArea is a part of a repository that exactly one binding governs. */
export type GovernedArea = "work_items" | "changes" | "definition";

/** RepoBinding is one provider's copy of a canonical repository. */
export interface RepoBinding {
  ref: BindingRef;
  /** locator is the display name now, such as `owner/repo`. A rename rewrites it; nothing keys on it. */
  locator: string;
  url: string | null;
  boundAt: number;
}

/** Repository is the canonical record: one wboard ID, its bindings, and the binding that governs each area. */
export interface Repository {
  id: RepoId;
  /** bindings has one entry for a normal repository and more only when it is dual-homed. Never empty. */
  bindings: RepoBinding[];
  /** governing names, per area, one of `bindings`. All three areas are always set. */
  governing: Record<GovernedArea, BindingRef>;
  createdAt: number;
}
