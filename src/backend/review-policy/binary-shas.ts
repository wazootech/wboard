import type { SyncFile } from "@/core/verdict/sync-hash.ts";

/** binaryShasOf maps each changed file's path to its blob sha, for the patch identity of a binary file. */
export function binaryShasOf(files: SyncFile[]): Record<string, string> {
  const shas: Record<string, string> = {};
  for (const file of files) if (file.sha !== null) shas[file.path] = file.sha;
  return shas;
}
