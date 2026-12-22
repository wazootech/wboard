import type { SyncFile } from "@/core/verdict/sync-hash.ts";

/**
 * binaryShasOf maps each changed file's path to its blob sha, for the patch identity. A null sha is kept: patchIdentityOf
 * refuses one on a file that was not removed and has hunks.
 */
export function binaryShasOf(files: SyncFile[]): Record<string, string | null> {
  return Object.fromEntries(files.map((file) => [file.path, file.sha]));
}
