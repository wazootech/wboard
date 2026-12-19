import { type Canonical, canonicalize } from "@/core/log/canonical.ts";
import { sha256Hex } from "@/core/log/hash.ts";

/** SyncFile is a path and its blob sha; a removed file has a null sha. */
export interface SyncFile {
  path: string;
  sha: string | null;
}

const TEXT = new TextEncoder();

/** compareBytes orders strings bytewise in UTF-8. */
function compareBytes(a: string, b: string): number {
  return Buffer.compare(TEXT.encode(a), TEXT.encode(b));
}

/** syncHashOf is the SHA-256 of the files sorted bytewise by path, each as `[path, sha ?? ""]`. Order and duplicates do not matter. */
export function syncHashOf(files: SyncFile[]): string {
  const unique = new Map<string, [string, string]>();
  for (const file of files) unique.set(JSON.stringify([file.path, file.sha ?? ""]), [file.path, file.sha ?? ""]);
  const pairs = [...unique.values()].sort((a, b) => compareBytes(a[0], b[0]) || compareBytes(a[1], b[1]));
  return sha256Hex(canonicalize(pairs as Canonical));
}
