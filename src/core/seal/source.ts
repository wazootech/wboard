/** PullEnd is where a pull request stands: its head branch and the head and base commits. */
export interface PullEnd {
  headRef: string;
  headSha: string;
  baseSha: string;
}

/** ChangedFile is one entry of a compare's file list. */
export interface ChangedFile {
  filename: string;
  previous_filename?: string;
  /** sha is the file's blob hash; null when GitHub gave none, which a binary file needs. */
  sha: string | null;
  status: string;
}

/** Comparison is a three-dot compare as the provider gave it. */
export interface Comparison {
  /** diff is the unified diff; undefined when the provider refused it as too large. */
  diff: string | undefined;
  files: ChangedFile[];
  /** expected is how many files the diff changes; `files` must match it. */
  expected: number;
  mergeBase: string;
}

/**
 * ScopeSource is what captureScope reads from a provider. Core imports no GitHub client, so the provider implements
 * this. A retryable failure is thrown as a TransientError; any other throw is an answer.
 */
export interface ScopeSource {
  /** repo is the repository's default branch, or null unless the repository answers 200. */
  repo(): Promise<{ defaultBranch: string } | null>;
  /** branchHead is the branch's head SHA, or null on a 404 only. */
  branchHead(branch: string): Promise<string | null>;
  /** pullHead reads a pull request's head, or null when it has none. */
  pullHead(pull: number): Promise<PullEnd | null>;
  /** compare is the three-dot compare `base...head`. */
  compare(base: string, head: string): Promise<Comparison>;
  /** headModes reads the head-tree modes of `paths`; `{}` on any failure, so those paths stay unknown. */
  headModes(head: string, paths: string[]): Promise<Record<string, string>>;
}
