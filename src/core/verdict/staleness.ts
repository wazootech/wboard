import type { VerdictRecord } from "@/core/verdict/record.ts";
import { type SyncFile, syncHashOf } from "@/core/verdict/sync-hash.ts";

/** BaseChanges is the files changed on the base branch since a verdict's syncBase; cut means the list may be partial. */
export interface BaseChanges {
  paths: string[];
  cut: boolean;
}

/** LiveState is what the gate reads now, to judge a verdict against. */
export interface LiveState {
  /** The live patch identity; null matches nothing. */
  identity: string | null;
  /** Every path the pull request changes. */
  paths: string[];
  /** Live blob shas of the files; a path that no longer exists has a null sha. */
  files: SyncFile[];
  baseTip: string;
  /** The base compare since syncBase; undefined when it could not be read. Unused when the tip is unmoved. */
  baseChanges: BaseChanges | undefined;
}

/** StaleReason says why a verdict no longer holds. */
export type StaleReason = "coverage_stale" | "base_touched" | "base_unreadable" | "uncovered_path" | "no_identity";

/** Staleness is derived on every gate read and never stored. */
export type Staleness = { stale: false } | { stale: true; reason: StaleReason };

const stale = (reason: StaleReason): Staleness => ({ stale: true, reason });

/** coveredFiles is the live files at the covered paths, with a null sha for a covered path that is gone. */
export function coveredFiles(covers: readonly string[], files: readonly SyncFile[]): SyncFile[] {
  const live = new Map(files.map((f) => [f.path, f.sha]));
  return covers.map((path) => ({ path, sha: live.get(path) ?? null }));
}

/** staleness says whether a verdict is stale against the live state; a null identity is stale. */
export function staleness(verdict: VerdictRecord, live: LiveState): Staleness {
  if (live.identity === null) return stale("no_identity");
  const { covers, syncHash, syncBase } = verdict.coverage;
  if (syncHashOf(coveredFiles(covers, live.files)) !== syncHash) return stale("coverage_stale");
  const { coverage } = verdict.requirement;
  const wanted = coverage === "every_changed_path" ? live.paths : coverage.paths;
  if (wanted.some((path) => !covers.includes(path))) return stale("uncovered_path");
  if (live.baseTip === syncBase) return { stale: false };
  if (!live.baseChanges || live.baseChanges.cut) return stale("base_unreadable");
  if (live.baseChanges.paths.some((path) => covers.includes(path))) return stale("base_touched");
  return { stale: false };
}
