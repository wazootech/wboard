import type { BindingRef } from "@/core/scm/types.ts";

/** SPEC_VERSION is the one Open Factory Spec version wboard reads. */
export const SPEC_VERSION = "0.2.0";

/**
 * REFS_VERSION is that version with wboard's one addition: each repository is named by its provider, instance and ID
 * (#250). It is compared as an exact string, since SemVer order ignores what follows the `+`. A file of SPEC_VERSION
 * names repositories by `owner/name` and reads as it always has.
 */
export const REFS_VERSION = `${SPEC_VERSION}+wboard.1`;

/** FactoryFiles is what a read of the default branch at one commit returns, before any parsing. */
export interface FactoryFiles {
  /** factory: the text of `factory.yaml`. */
  factory: string;
  /** workers: the text of each `workers/<name>/worker.md`, keyed by directory name. */
  workers: Readonly<Record<string, string>>;
  /** directories: the names of the directories at the repository root. */
  directories: readonly string[];
  /** workerDirectories: the names inside each `workers/<name>/` directory besides `worker.md`, keyed by worker name. */
  workerDirectories: Readonly<Record<string, readonly string[]>>;
}

/** Refusal names one section that wboard will not honour and why. It never carries a file value. */
export interface Refusal {
  /** section: the file and key path, with every character in `[A-Za-z0-9_.-]` or `/`, `:`. */
  section: string;
  /** reason: a fixed sentence, at most with a version or a governing repository's name from the file. */
  reason: string;
}

/** FactoryRole is one declared worker, resolved against the factory defaults. */
export interface FactoryRole {
  name: string;
  /** kind: the worker's role in the factory; `custom` when omitted or null. */
  kind: string;
  /** model: the effective model after the cascade, never empty. */
  model: string;
  /** promptHash: SHA-256 of the LF-normalised body of `worker.md`. */
  promptHash: string;
  /** spawnableBy: declared worker names, as written, recorded and unenforced; null when omitted. */
  spawnableBy: string[] | null;
}

/** ParsedFactory is a factory that wboard can honour in full. */
export interface ParsedFactory {
  specVersion: string;
  name: string;
  /**
   * repositories: every listed repository, sorted. In a file of SPEC_VERSION, `owner/name` on GitHub and
   * `forge:owner/name` elsewhere; in one of REFS_VERSION, its copies' keys and never a name.
   */
  repositories: string[];
  /** roles: sorted by name. The foreman is among them and is not startable. */
  roles: FactoryRole[];
  /** coordinator: the foreman's name. */
  coordinator: string;
  /** ignored: names of warned and ignored sections, at most 20, each at most 80 characters. */
  ignored: string[];
}

/** FactoryParse is the outcome of a parse: a factory, or every reason it is refused and the sections ignored so far. */
export type FactoryParse =
  | {
      ok: true;
      factory: ParsedFactory;
      /** ignoredTotal: how many names were ignored in all, though `factory.ignored` is cut to 20. */
      ignoredTotal: number;
    }
  | {
      ok: false;
      refusals: Refusal[];
      ignored: string[];
      /** refusedTotal: how many sections were refused in all, though `refusals` is cut to a few. */
      refusedTotal: number;
      /** ignoredTotal: how many names were ignored in all, though `ignored` is cut to 20. */
      ignoredTotal: number;
    };

/** YamlResult is a safe YAML read: the value, or a fixed reason it was refused. */
export type YamlResult = { ok: true; value: unknown } | { ok: false; reason: string };

/** FactoryRead is what reading a repository's factory gives: no factory, or its files at one commit. */
export type FactoryRead =
  | { found: false; at?: BindingRef }
  | {
      found: true;
      /** sha: the default branch head every file was read at. */
      sha: string;
      files: FactoryFiles;
      /** at is the provider's own ID of the repository that was read, when it gave one. It alone proves membership. */
      at?: BindingRef;
      /** sources: `[path, sha256 of the raw bytes]`, sorted by path. */
      sources: [string, string][];
    };
