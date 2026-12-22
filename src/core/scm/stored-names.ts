import type { RepoId } from "@/core/scm/types.ts";

/** RecordKind is a kind of stored record that names a repository. */
export type RecordKind =
  | "delegations"
  | "runs"
  | "spend"
  | "verdicts"
  | "seals"
  | "events"
  | "messages"
  | "waivers"
  | "presence"
  | "host_runs";

/** StoredName is one `owner/repo` as old records hold it, lower-case, and how they use it. */
export interface StoredName {
  name: string;
  /** uses counts the records of each kind that hold the name. */
  uses: Partial<Record<RecordKind, number>>;
  oldest: number | null;
  newest: number | null;
  /** undated is true when a record that uses the name has no time, so the oldest is not known. */
  undated: boolean;
}

/** KnownRepository is a repository the registry ties to a name: its wboard ID and GitHub's. */
export interface KnownRepository {
  repo: RepoId;
  id: string;
}

/** NamedRecords is a stored name with what the registry knows under it. */
export interface NamedRecords extends StoredName {
  /** runs are the repositories of the recorded runs whose Start asked for this name. */
  runs: (KnownRepository & { count: number })[];
  /** seen are the repositories GitHub has answered with under this name. */
  seen: KnownRepository[];
}

/** KnownName is a name the registry has known one repository by, from when it first did to when it last did. */
export interface KnownName {
  name: string;
  first: number;
  last: number;
  /** from is when the start of the run that recorded it vouches for the name, a little before `first`. */
  from?: number;
}

/**
 * Cutoff is where one report stops: its time, and the last row of each table that only grows. Tables that replace their
 * rows, and key-value records, are cut by the time.
 */
export interface Cutoff {
  at: number;
  rows: Record<string, number>;
}

/** StoredNames is every repository name in the org's records up to a cutoff, and what could not be covered. */
export interface StoredNames {
  cutoff: Cutoff;
  names: NamedRecords[];
  /** known is every name the registry has known a repository by, under GitHub's ID for it. */
  known: Record<string, KnownName[]>;
  cut: string[];
  /** unreadable counts, by kind, the records that hold something in a name's place that is not one. */
  unreadable: Partial<Record<RecordKind, number>>;
}

const OWNER_REPO = String.raw`([a-z0-9][a-z0-9-]*\/(?!\.{1,2}(?![a-z0-9._-]))[a-z0-9._-]+)`;
const BARE = new RegExp(`^${OWNER_REPO}$`, "i");
const REFERENCE = [
  new RegExp(String.raw`^(?:[a-z]+:)?${OWNER_REPO}#\d+(?:@\d+)?$`, "i"),
  new RegExp(String.raw`^https://github\.com/${OWNER_REPO}/(?:pull|issues)/\d+(?:[/?#].*)?$`, "i"),
];
/** REPO_KEYS are the fields whose text is a bare `owner/repo`. */
const REPO_KEYS = new Set(["repo", "repository", "repositories", "scopes"]);
/** FREE_TEXT is what a person or a model wrote. A name in it is not a reference, and a body is never read. */
const FREE_TEXT = new Set(["body", "why", "reason", "title", "note"]);

/** referenceName is the lower-case `owner/repo` of a work item or pull request reference, or undefined. */
export function referenceName(text: string): string | undefined {
  for (const form of REFERENCE) {
    const name = form.exec(text)?.[1];
    if (name) return name.toLowerCase();
  }
  return undefined;
}

/** Found is the names one record holds, and whether a repository field held something that is not a name. */
export interface Found {
  names: Set<string>;
  unreadable: boolean;
}

/** collectNames adds every repository name a stored value refers to into `found`. `key` is the field it sits in. */
export function collectNames(value: unknown, found: Found, key = ""): void {
  if (typeof value === "string") {
    const named = referenceName(value) ?? (REPO_KEYS.has(key) ? BARE.exec(value)?.[1]?.toLowerCase() : undefined);
    if (named) found.names.add(named);
    else if (REPO_KEYS.has(key) && value !== "") found.unreadable = true;
  } else if (Array.isArray(value)) {
    for (const item of value) collectNames(item, found, key);
  } else if (typeof value === "object" && value !== null) {
    for (const [field, item] of Object.entries(value)) if (!FREE_TEXT.has(field)) collectNames(item, found, field);
  }
}
