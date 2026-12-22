import type { MergedPull } from "@/core/log/override.ts";
import type { Fact } from "@/core/scm/fact.ts";
import type { ChangeRef, ChangeState, Located, RevisionRef, WorkItemRef } from "@/core/scm/types.ts";
import type { SyncFile } from "@/core/verdict/sync-hash.ts";

/** Cursor is an opaque position a provider hands out. wboard stores it and never parses it. */
export type Cursor = string;

/** Page is one page of results; `next` is null on the last page. */
export interface Page<T> {
  items: T[];
  next: Cursor | null;
}

/** AccountView is a provider account: its scoped ID, and a lower-case handle for display only. */
export interface AccountView {
  account: string;
  handle: string;
}

/** ItemState is where an issue or change stands. `merged` applies to changes only. */
export type ItemState = "open" | "closed" | "merged";

/** CheckResult is the combined result of a revision's checks. */
export type CheckResult = "passed" | "pending" | "failed";

/** ReviewDecision is a change's review standing. */
export type ReviewDecision = "approved" | "changes_requested" | "required";

/** ChangeEvaluation is what a gate needs to know about a change, read at one head. */
export interface ChangeEvaluation {
  /** at is the head revision these facts describe; a gate compares it with the head a verdict pinned. */
  at: RevisionRef;
  checks: Fact<CheckResult>;
  review: Fact<ReviewDecision>;
  /** mergeable is present true only when the provider says it can merge now. */
  mergeable: Fact<boolean>;
  /** requested lists reviewers asked, as lower-case handles; a team is `org/slug`. Empty when none or not read. */
  requested: string[];
}

/** ChangeSummary is a change as a board row needs it. */
export interface ChangeSummary {
  ref: Located<ChangeRef>;
  status: ItemState;
  draft: boolean;
  evaluation: ChangeEvaluation;
  /** messages are the newest revision messages, up to 30, for session trailers; empty when the provider has none. */
  messages: string[];
}

/** ChangeView is a change under evaluation, read in full: a GitHub pull request, a GitLab merge request, an Entire Trail. */
export interface ChangeView extends ChangeSummary {
  /** pin holds the base, head and patch identity (patch null when the provider cannot supply one). */
  pin: ChangeState;
  /** source and target name the line of work being merged and the one it merges into; opaque, for display and rules. */
  source: string;
  target: string;
  targetIsDefault: boolean;
  /** fromFork is true when the change comes from another repository. */
  fromFork: boolean;
  /** changedCount is how many paths the change touches. */
  changedCount: Fact<number>;
  /** merge is set for a merged change when the provider names its merge commit. */
  merge?: MergedPull;
}

/** WorkItemView is an issue or change as the board lists it. */
export interface WorkItemView {
  ref: Located<WorkItemRef>;
  title: string;
  state: ItemState;
  assignees: AccountView[];
  labels: string[];
  /** fields are provider board fields by name, such as GitHub Project `Status` and `Priority`. Empty when none. */
  fields: Record<string, string>;
  updatedAt: string;
  /** change is the change that speaks for an issue (open first, else newest); for a change item, itself; else null. */
  change: ChangeSummary | null;
  /** inScope is false when a changed-since read finds the item no longer matches the source's filter. */
  inScope: boolean;
}

/** WorkItemText is the words of an item, as a reviewer reads them. */
export interface WorkItemText {
  title: string;
  body: string;
}

/** PatchRead is a change's patch: its text, every touched path (both sides of a rename), and file modes. */
export interface PatchRead {
  text: string;
  paths: string[];
  /** modes maps a path to the provider's own mode string; absent when the provider has no file modes. */
  modes: Fact<Record<string, string>>;
}

/** ChangedFiles is a change's files: every touched path (both sides of a rename), and each file's blob ID. */
export interface ChangedFiles {
  paths: string[];
  /**
   * files holds each file at its new path; `sha` is its blob ID. It may be null for a removed file, and for one with
   * no changed lines, such as a mode change, which only the diff can prove: patchIdentityOf gives a binary edit without
   * a blob ID no identity. A provider that cannot give any other file's blob ID answers the whole read as unknown.
   */
  files: SyncFile[];
}

/** SourceEvent says a work item changed or left scope. `source` is stable and unique within the provider instance. */
export interface SourceEvent {
  source: string;
  /** at is when the provider says it happened, in ms. */
  at: number;
  subject: WorkItemRef;
  removed: boolean;
}
