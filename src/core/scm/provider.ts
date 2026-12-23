import type { Fact } from "@/core/scm/fact.ts";
import type { BaseChanges } from "@/core/verdict/staleness.ts";
import type { RepoDirectory } from "@/core/scm/directory.ts";
import type { ProviderProfile, WriteCapability } from "@/core/scm/capability.ts";
import type {
  AccountView,
  ChangedFiles,
  ChangeView,
  CheckResult,
  Cursor,
  Page,
  PatchRead,
  SourceEvent,
  WorkItemText,
  WorkItemView,
} from "@/core/scm/view.ts";
import type { ChangeRef, ChangeState, RepoRef, RevisionRef, WorkItemRef } from "@/core/scm/types.ts";

/** WorkItemQuery says which items to list. `scope` is a provider-defined source, opaque to core. */
export interface WorkItemQuery {
  scope: string;
  limit: number;
  /** changedSince, in ms, limits the read to items changed since then, including ones that left scope; null reads all. */
  changedSince: number | null;
}

/** SourceReader is the read side. A fact-returning method answers absent for a lacking capability; others throw CapabilityError. */
export interface SourceReader {
  listWorkItems(query: WorkItemQuery, after: Cursor | null): Promise<Page<WorkItemView>>;
  readWorkItemText(item: WorkItemRef): Promise<WorkItemText>;
  readChange(change: ChangeRef): Promise<ChangeView>;
  readPatch(pin: ChangeState): Promise<PatchRead>;
  /** readDiff is the patch's text alone, its paths unread; a failed request throws. */
  readDiff(pin: ChangeState): Promise<string>;
  /**
   * readChangedFiles lists what changed from `pin.base` to `pin.head`, by revision and never by change number, so a
   * later push cannot change the answer. Unknown unless exactly `count` files are listed; a failed request throws.
   */
  readChangedFiles(pin: ChangeState, count: number): Promise<Fact<ChangedFiles>>;
  /** readHeadModes reads the modes of `paths` in head's tree, leaving out unlisted ones; unknown unless read in full. */
  readHeadModes(head: RevisionRef, paths: string[]): Promise<Fact<Record<string, string>>>;
  /** readBranchTip reads the branch's newest revision; unknown when the answer names none, and a failed request throws. */
  readBranchTip(repo: RepoRef, branch: string): Promise<Fact<RevisionRef>>;
  /** readBaseChanges lists what changed from `since` to `tip`, `cut` when the list may be short; a failure throws. */
  readBaseChanges(since: RevisionRef, tip: RevisionRef): Promise<BaseChanges>;
  /** readChecks reads one revision's checks; `target` names the line whose required checks also count, or null. */
  readChecks(revision: RevisionRef, target: string | null): Promise<Fact<CheckResult>>;
  /** readRequiredChecks counts the checks `target` requires; the gate blocks on zero. */
  readRequiredChecks(target: ChangeRef): Promise<Fact<number>>;
  pollEvents(after: Cursor | null, limit: number): Promise<Page<SourceEvent>>;
  /** readActor is the account the provider's credential acts as. */
  readActor(): Promise<Fact<AccountView>>;
}

/** WriteRefusal is why a write did not happen. */
export type WriteRefusal = "refused" | "not_granted" | "unavailable";

/** WriteResult is a finished write with the account it ran as, or a refusal. It never throws for a provider's refusal. */
export type WriteResult<T> =
  { ok: true; value: T; as: AccountView } | { ok: false; refusal: WriteRefusal; detail: string };

/** Access is a short-lived credential for named write capabilities on one repository. Never logged or stored in a record. */
export interface Access {
  token: string;
  expiresAt: number | null;
  capabilities: WriteCapability[];
}

/** AssignRequest assigns `account`; with `onlyIfFree` it does nothing when someone already holds the item. */
export interface AssignRequest {
  item: WorkItemRef;
  account: string;
  /** handle is the account's login, for providers that assign by name (GitHub). */
  handle: string;
  onlyIfFree: boolean;
}

/** MergeRequest merges a change at exactly `expect`; the provider refuses when the head moved. */
export interface MergeRequest {
  change: ChangeRef;
  expect: RevisionRef;
}

/** SourceWriter is the write side. Each method needs its capability granted. */
export interface SourceWriter {
  assign(request: AssignRequest): Promise<WriteResult<{ assigned: boolean }>>;
  /** merge returns the revision the merge produced. A lost answer is re-read before it is called failed. */
  merge(request: MergeRequest): Promise<WriteResult<RevisionRef>>;
  access(repo: RepoRef, capabilities: WriteCapability[]): Promise<WriteResult<Access>>;
}

/** SourceProvider is one provider instance bound to one credential. How it is built is #249's. */
export interface SourceProvider {
  profile: ProviderProfile;
  read: SourceReader;
  write: SourceWriter;
}

/** ChangeLink is one change request made from a branch. */
export interface ChangeLink {
  /** id is the provider-scoped change ID, as in ChangeRef. */
  id: string;
  url: string;
  open: boolean;
  /** head is the revision it ends at. */
  head: string;
}

/** ChangeText is the branch a change request is opened from, and its words. */
export interface ChangeText {
  branch: string;
  title: string;
  body: string;
}

/**
 * ChangeOpener is what delivering a run's work asks of a provider (#399), with the person's own credential: whether a
 * remote is the task's repository, and the change request of a branch. A request that fails throws.
 */
export interface ChangeOpener {
  directory: Pick<RepoDirectory, "resolve" | "locatorOf">;
  /** pushUrl returns `configured`, a git remote's URL, when it names `repo` at this provider, and nothing otherwise. */
  pushUrl(repo: RepoRef, configured: string): string | undefined;
  /** findFrom lists the change requests made from `branch` of `repo` itself, open or not. */
  findFrom(repo: RepoRef, branch: string): Promise<ChangeLink[]>;
  /** openFrom opens a change request into the default branch, or answers the one that is already open for the branch. */
  openFrom(repo: RepoRef, text: ChangeText): Promise<ChangeLink>;
}
