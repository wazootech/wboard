import { UNCONFIRMED_MERGE } from "@/core/log/override.ts";
import { CAPABILITIES, CapabilityError, type ProviderProfile } from "@/core/scm/capability.ts";
import type { RepoDirectory } from "@/core/scm/directory.ts";
import { absentOf, presentOf, unknownOf } from "@/core/scm/fact.ts";
import type { MergeRequest, SourceProvider, SourceReader, SourceWriter, WriteResult } from "@/core/scm/provider.ts";
import type { RepoReader } from "@/core/scm/repo-reader.ts";
import { TransientError } from "@/core/scm/transient.ts";
import type { ChangeRef, ChangeState, ProviderRef, RepoRef, RevisionRef } from "@/core/scm/types.ts";
import type { ChangeView } from "@/core/scm/view.ts";
import type { ScopeSource } from "@/core/seal/source.ts";
import { commit, type Forge, forgeDiff, forgeFiles, tipOf } from "./fake-forge.ts";

/** FORGE is the fake's provider instance: not GitHub's kind, host or ID shapes. */
export const FORGE: ProviderRef = { kind: "forge", instance: "forge.test" };

const NO_EVENTS = "a forge keeps no event feed";
const REPO = "repo_0f0f0f0f-1111-4222-8333-444444444444";
const BINDING = "R-one";
const ITEM = "7";

/** FORGE_PROFILE says the fake has every capability but `events`, so a caller that assumes all of them fails. */
export const FORGE_PROFILE: ProviderProfile = {
  provider: FORGE,
  has: CAPABILITIES.filter((c) => c !== "events"),
  lacks: { events: NO_EVENTS },
};

/** forgeDirectory names the one repository a forge holds; its binding ID is not a number. */
export function forgeDirectory(forge: Forge): RepoDirectory {
  const ref: RepoRef = { repo: REPO, binding: { provider: FORGE, id: BINDING } };
  return {
    resolve: async (locator) => (locator.toLowerCase() === forge.locator ? ref : undefined),
    locatorOf: (found) => (found.repo === ref.repo ? forge.locator : undefined),
  };
}

/** own is true for the one repository this forge holds. */
const own = ({ repo, binding }: RepoRef) =>
  repo === REPO && binding.id === BINDING && binding.provider.kind === FORGE.kind;

const isChange = (forge: Forge, ref: ChangeRef) => own(ref.repo) && ref.id === forge.change.id;

/** missing is a lasting failure, as a 404 is: never a TypeError, which would count as worth retrying. */
const missing = (what: string): never => {
  throw new Error(`forge.test has no such ${what}`);
};

/** revision is a commit of this forge's repository, or an error. */
const revision = (forge: Forge, ref: RevisionRef): string =>
  own(ref.repo) && forge.commits[ref.id] ? ref.id : missing("commit");

/** between is what a change's pin holds: both revisions checked. */
const between = (forge: Forge, pin: ChangeState) => [revision(forge, pin.base), revision(forge, pin.head)] as const;

function viewOf(forge: Forge, ref: ChangeRef): ChangeView {
  if (!isChange(forge, ref)) return missing("change");
  const { change } = forge;
  const { repo } = ref;
  const head = { repo, id: change.mergeCommit ? change.mergedHead! : tipOf(forge, change.source) };
  return {
    ref: { ref: { repo, id: change.id }, locator: `${forge.locator}!${change.id}`, url: forge.link },
    status: change.mergeCommit ? "merged" : "open",
    draft: false,
    evaluation: {
      at: head,
      checks: absentOf("not read with the change"),
      review: absentOf("no review rule"),
      mergeable: forge.mergeable === "unknown" ? unknownOf("still working it out") : presentOf(forge.mergeable),
      requested: [],
    },
    messages: [],
    pin: { change: { repo, id: change.id }, base: { repo, id: tipOf(forge, change.target) }, head, patch: null },
    source: change.source,
    target: change.target,
    targetIsDefault: change.target === "main",
    fromFork: change.fromFork === true,
    changedCount: presentOf(forgeFiles(forge, tipOf(forge, change.target), head.id).length + (forge.short ? 1 : 0)),
    ...(change.mergeCommit && { merge: { sha: change.mergeCommit } }),
  };
}

/** forgeReader reads `forge` as the contract's read side. */
export function forgeReader(forge: Forge): SourceReader {
  return {
    listWorkItems: async () => ({ items: [], next: null }),
    readWorkItemText: async (item) => (own(item.repo) && item.id === ITEM ? forge.item : missing("item")),
    readChange: async (change) => viewOf(forge, change),
    readDiff: async (pin) => forgeDiff(forge, ...between(forge, pin)),
    readPatch: async (pin) => {
      const [base, head] = between(forge, pin);
      const paths = forgeFiles(forge, base, head).map((file) => file.path);
      return { text: forgeDiff(forge, base, head), paths, modes: absentOf("modes are in the diff") };
    },
    readChangedFiles: async (pin, count) => {
      const files = forgeFiles(forge, ...between(forge, pin));
      forge.during?.();
      if (files.length !== count) return unknownOf("forge.test did not list every file");
      return presentOf({ paths: files.map((file) => file.path), files });
    },
    readHeadModes: async (head, paths) =>
      forge.commits[head.id]
        ? presentOf(Object.fromEntries(paths.map((path) => [path, "100644"])))
        : unknownOf("no such commit"),
    readBranchTip: async (repo, branch) =>
      own(repo) && forge.branches[branch] ? presentOf({ repo, id: tipOf(forge, branch) }) : missing("branch"),
    readBaseChanges: async (since, tip) => ({
      paths: forgeFiles(forge, revision(forge, since), revision(forge, tip)).map((file) => file.path),
      cut: false,
    }),
    readChecks: async ({ repo, id }) => {
      if (forge.down) throw new TransientError("forge.test is down");
      if (!own(repo) || !forge.commits[id]) return unknownOf("forge.test has no such commit");
      return forge.checks[id] ?? presentOf("passed");
    },
    readRequiredChecks: async (change) => {
      if (!isChange(forge, change)) return missing("change");
      return forge.required === "unknown" ? unknownOf("forge.test will not say") : presentOf(forge.required);
    },
    pollEvents: async () => {
      throw new CapabilityError("events", NO_EVENTS);
    },
    readActor: async () => presentOf({ account: "acct-ada", handle: "ada" }),
  };
}

const BOT = { account: "acct-bot", handle: "forge-bot" };
const refusal = (detail: string) => ({ ok: false, refusal: "refused", detail }) as const;

/** unmergeable is why the forge refuses this merge, or undefined. */
function unmergeable(forge: Forge, { change, expect }: MergeRequest): string | undefined {
  if (!isChange(forge, change)) return "no such change";
  if (forge.change.mergeCommit) return "it is already merged";
  if (forge.mergeable !== true) return "it cannot be merged";
  if (forge.refuses) return "a branch rule";
  return expect.id === tipOf(forge, forge.change.source) ? undefined : "the head moved";
}

/** land puts `head` on the target branch and returns the merge commit. */
function land(forge: Forge, head: string): string {
  const { target } = forge.change;
  const tip = tipOf(forge, target);
  const id = commit(forge, tip, { ...forge.commits[tip]!.files, ...forge.commits[head]!.files });
  forge.branches[target] = id;
  Object.assign(forge.change, { mergeCommit: id, mergedHead: head });
  return id;
}

/** merge lands the change. A lost answer is read back before it is called failed, as the contract asks. */
function merge(forge: Forge, request: MergeRequest): WriteResult<RevisionRef> {
  forge.merges.push(request.expect.id);
  const why = unmergeable(forge, request);
  if (why) return refusal(`forge.test refused the merge: ${why}`);
  const done = (id: string) => ({ ok: true, value: { repo: request.change.repo, id }, as: BOT }) as const;
  const answer = forge.lose === "merge" ? undefined : land(forge, request.expect.id);
  if (answer && !forge.lose) return done(answer);
  forge.lost += 1;
  const readBack = forge.lose === "readback" ? undefined : viewOf(forge, request.change);
  const sha = readBack?.pin.head.id === request.expect.id ? readBack.merge?.sha : undefined;
  return sha ? done(sha) : { ok: false, refusal: "unavailable", detail: UNCONFIRMED_MERGE };
}

/** forgeWriter merges, assigns and mints on `forge`. */
export function forgeWriter(forge: Forge): SourceWriter {
  return {
    assign: async ({ item, handle, onlyIfFree }) => {
      if (!own(item.repo) || item.id !== ITEM) return refusal("forge.test has no such item");
      if (onlyIfFree && forge.assignees.length > 0) return { ok: true, value: { assigned: false }, as: BOT };
      forge.assignees.push(handle);
      return { ok: true, value: { assigned: true }, as: BOT };
    },
    merge: async (request) => merge(forge, request),
    access: async (repo, capabilities) => {
      if (!own(repo)) return { ok: false, refusal: "not_granted", detail: "forge.test has no such repository" };
      return { ok: true, value: { token: "forge-token", expiresAt: null, capabilities }, as: BOT };
    },
  };
}

/** forgeProvider is `forge` as a SourceProvider. */
export function forgeProvider(forge: Forge): SourceProvider {
  return { profile: FORGE_PROFILE, read: forgeReader(forge), write: forgeWriter(forge) };
}

/** forgeScope reads what a run pushed, for a checkpoint seal. */
function forgeScope(forge: Forge): ScopeSource {
  return {
    repo: async () => ({ defaultBranch: "main" }),
    branchHead: async (branch) => forge.branches[branch] ?? null,
    pullHead: async () => ({
      headRef: forge.change.source,
      headSha: tipOf(forge, forge.change.source),
      baseSha: tipOf(forge, forge.change.target),
    }),
    compare: async (base, head) => {
      const from = forge.branches[base] ?? base;
      const files = forgeFiles(forge, from, head).map((f) => ({ filename: f.path, sha: f.sha, status: "modified" }));
      return { diff: forgeDiff(forge, from, head), files, expected: files.length, mergeBase: from };
    },
    headModes: async () => ({}),
  };
}

/** forgeRepoReader is `forge` as the reader a review takes, with the directory that names its repository. */
export function forgeRepoReader(forge: Forge, directory: RepoDirectory): RepoReader {
  return { reader: forgeReader(forge), directory, scope: () => forgeScope(forge) };
}
