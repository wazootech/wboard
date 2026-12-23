import type { RepoDirectory } from "@/core/scm/directory.ts";
import type { Fact } from "@/core/scm/fact.ts";
import type { SourceReader } from "@/core/scm/provider.ts";
import type { RepoRef } from "@/core/scm/types.ts";
import type { ScopeSource } from "@/core/seal/source.ts";
import { Said } from "@/core/scm/transient.ts";

/** How one repository is read with one credential. A composition root builds it, so callers name no provider. */

/** RepoReads are the reads the gate, a review's material, a seal's deploy check and a waiver make. */
export type RepoReads = Pick<
  SourceReader,
  | "readChange"
  | "readWorkItemText"
  | "readPatch"
  | "readDiff"
  | "readChangedFiles"
  | "readHeadModes"
  | "readBranchTip"
  | "readBaseChanges"
  | "readChecks"
  | "readRequiredChecks"
>;

/**
 * RepoReader is a provider's readers bound to one credential, with the directory that names repositories for them. The
 * credential stays inside: nothing here gives it back.
 */
export interface RepoReader {
  reader: RepoReads;
  directory: RepoDirectory;
  /** scope reads what a run pushed to `repo`, for a checkpoint seal. */
  scope(repo: RepoRef): ScopeSource;
}

/** repoIn names the repository `locator` (`owner/name`) as `source` does, and throws when it cannot. */
export async function repoIn(source: Pick<RepoReader, "directory">, locator: string): Promise<RepoRef> {
  const repo = await source.directory.resolve(locator);
  if (!repo) throw new Said(`the repository ${locator} is not visible`);
  return repo;
}

/** known returns a present fact's value, and throws the reason of any other, so it never passes for an answer. */
export function known<T>(fact: Fact<T>): T {
  if (fact.state !== "present") throw new Said(fact.reason);
  return fact.value;
}

/**
 * headModesOf reads the modes of `paths` in head's tree. It gives none when the tree is not read in full, so those
 * paths stay unknown.
 */
export async function headModesOf(
  source: RepoReader,
  head: Parameters<RepoReads["readHeadModes"]>[0],
  paths: string[],
): Promise<Record<string, string>> {
  const modes = await source.reader.readHeadModes(head, paths);
  return modes.state === "present" ? modes.value : {};
}
