import { UNCONFIRMED_MERGE } from "@/core/log/override.ts";
import { CAPABILITIES, CapabilityError, type ProviderProfile } from "@/core/scm/capability.ts";
import type { RepoDirectory } from "@/core/scm/directory.ts";
import { absentOf, presentOf, unknownOf } from "@/core/scm/fact.ts";
import type { SourceProvider, SourceReader, SourceWriter } from "@/core/scm/provider.ts";
import type { RepoReader } from "@/core/scm/repo-reader.ts";
import { TransientError } from "@/core/scm/transient.ts";
import type { ProviderRef, RepoRef } from "@/core/scm/types.ts";
import type { ChangeView } from "@/core/scm/view.ts";
import type { ScopeSource } from "@/core/seal/source.ts";
import { type Forge, forgeDiff, forgeFiles, tipOf } from "./fake-forge.ts";

/** FORGE is the fake's provider instance: not GitHub's kind, host or ID shapes. */
export const FORGE: ProviderRef = { kind: "forge", instance: "forge.test" };

const NO_EVENTS = "a forge keeps no event feed";

/** FORGE_PROFILE says the fake has every capability but `events`, so a caller that assumes all of them fails. */
export const FORGE_PROFILE: ProviderProfile = {
  provider: FORGE,
  has: CAPABILITIES.filter((c) => c !== "events"),
  lacks: { events: NO_EVENTS },
};

/** forgeDirectory names the one repository a forge holds; its binding ID is not a number. */
export function forgeDirectory(forge: Forge): RepoDirectory {
  const ref: RepoRef = { repo: `repo_${crypto.randomUUID()}`, binding: { provider: FORGE, id: "R-one" } };
  return {
    resolve: async (locator) => (locator.toLowerCase() === forge.locator ? ref : undefined),
    locatorOf: (found) => (found.repo === ref.repo ? forge.locator : undefined),
  };
}

function viewOf(forge: Forge, repo: RepoRef): ChangeView {
  const { change } = forge;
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
    fromFork: false,
    changedCount: presentOf(forgeFiles(forge, tipOf(forge, change.target), head.id).length),
    ...(change.mergeCommit && { merge: { sha: change.mergeCommit } }),
  };
}

/** forgeReader reads `forge` as the contract's read side. */
export function forgeReader(forge: Forge): SourceReader {
  return {
    listWorkItems: async () => ({ items: [], next: null }),
    readWorkItemText: async () => forge.item,
    readChange: async ({ repo }) => viewOf(forge, repo),
    readDiff: async (pin) => forgeDiff(forge, pin.base.id, pin.head.id),
    readPatch: async (pin) => {
      const paths = forgeFiles(forge, pin.base.id, pin.head.id).map((file) => file.path);
      return { text: forgeDiff(forge, pin.base.id, pin.head.id), paths, modes: absentOf("modes are in the diff") };
    },
    readChangedFiles: async (pin, count) => {
      const files = forgeFiles(forge, pin.base.id, pin.head.id);
      if (files.length !== count) return { state: "unknown", reason: "forge.test did not list every file" };
      return presentOf({ paths: files.map((file) => file.path), files });
    },
    readHeadModes: async (_head, paths) => presentOf(Object.fromEntries(paths.map((path) => [path, "100644"]))),
    readBranchTip: async (repo, branch) => presentOf({ repo, id: tipOf(forge, branch) }),
    readBaseChanges: async (since, tip) => ({
      paths: forgeFiles(forge, since.id, tip.id).map((file) => file.path),
      cut: false,
    }),
    readChecks: async (revision) => {
      if (forge.down) throw new TransientError("forge.test is down");
      return forge.checks[revision.id] ?? presentOf("passed");
    },
    readRequiredChecks: async () => presentOf(1),
    pollEvents: async () => {
      throw new CapabilityError("events", NO_EVENTS);
    },
    readActor: async () => presentOf({ account: "acct-ada", handle: "ada" }),
  };
}

/** forgeWriter merges, assigns and mints on `forge`. */
export function forgeWriter(forge: Forge): SourceWriter {
  const as = { account: "acct-bot", handle: "forge-bot" };
  return {
    assign: async (request) => {
      if (request.onlyIfFree && forge.assignees.length > 0) return { ok: true, value: { assigned: false }, as };
      forge.assignees.push(request.handle);
      return { ok: true, value: { assigned: true }, as };
    },
    merge: async ({ change, expect }) => {
      forge.merges.push(expect.id);
      const unconfirmed = { ok: false, refusal: "unavailable", detail: UNCONFIRMED_MERGE } as const;
      if (forge.lose === "merge") return unconfirmed;
      if (expect.id !== tipOf(forge, forge.change.source))
        return { ok: false, refusal: "refused", detail: "forge.test refused the merge: the head moved" };
      Object.assign(forge.change, { mergeCommit: `merge-of-${expect.id.slice(0, 8)}`, mergedHead: expect.id });
      // A lost answer is read again here, as the contract asks of a provider.
      return { ok: true, value: { repo: change.repo, id: forge.change.mergeCommit! }, as };
    },
    access: async (_repo, capabilities) => ({
      ok: true,
      value: { token: "forge-token", expiresAt: null, capabilities },
      as,
    }),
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
