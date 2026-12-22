import { canonicalize, type Canonical } from "@/core/log/canonical.ts";
import { sha256Hex } from "@/core/log/hash.ts";
import type { ReportEntry } from "@/core/scm/backfill.ts";
import type { Cutoff, StoredNames } from "@/core/scm/stored-names.ts";

/** REPORT_VERSION is the form of the digest. */
export const REPORT_VERSION = 1;

/** Approved is what a digest covers: the org, where the report stopped, what it left out, and each name's answer. */
export interface Approved {
  org: string;
  cutoff: Cutoff;
  cut: string[];
  unreadable: StoredNames["unreadable"];
  entries: ReportEntry[];
}

/**
 * reportDigest is one hash of what a person approves, so a later step can store exactly that. Counts and newest times
 * are left out: they do not change what would be stored.
 */
export function reportDigest({ org, cutoff, cut, unreadable, entries }: Approved): string {
  const names = entries.map((e) => [e.name, e.id, e.currentName, e.createdAt, e.oldest, e.flags, e.refusal]);
  return sha256Hex(
    canonicalize({ version: REPORT_VERSION, org, cutoff, cut, unreadable, names } as unknown as Canonical),
  );
}
