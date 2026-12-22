import { canonicalize, type Canonical } from "@/core/log/canonical.ts";
import { sha256Hex } from "@/core/log/hash.ts";
import type { RepositoryIdRead } from "@/core/scm/repository.ts";
import type { NamedRecords } from "@/core/scm/stored-names.ts";

/** Refusal is why a name is not linked. */
export type Refusal =
  | "not_visible"
  | "read_failed"
  | "not_read"
  | "no_record_date"
  | "no_created_date"
  | "created_after_records"
  | "runs_split"
  | "runs_disagree"
  | "seen_disagrees";

/** WHY says each refusal in words. */
export const WHY: Record<Refusal, string> = {
  not_visible:
    "GitHub shows you no such repository. It may be gone, or private and hidden from you: it answers both alike.",
  read_failed: "GitHub could not be read. Run the report again.",
  not_read: "Not read: the report reached its limit.",
  no_record_date: "A record that uses this name has no date, so the oldest is not known.",
  no_created_date: "GitHub gave no creation date.",
  created_after_records: "This repository was created after the oldest record, so the name meant another one then.",
  runs_split: "Runs under this name went to more than one repository.",
  runs_disagree: "Runs under this name went to a different repository from the one GitHub gives now.",
  seen_disagrees: "wboard has seen another repository under this name.",
};

/** ReportEntry is one name's line: a proposed link with what a person needs to judge it, or a refusal. */
export interface ReportEntry {
  name: string;
  uses: NamedRecords["uses"];
  oldest: number | null;
  newest: number | null;
  decision: "link" | "refused";
  /** id, currentName and createdAt are GitHub's, and only there for a link. */
  id: string | null;
  currentName: string | null;
  createdAt: number | null;
  /** runs counts the recorded runs that confirm a link. */
  runs: number;
  renamed: boolean;
  refusal: Refusal | null;
  /** detail says which repositories the runs went to. */
  detail: string | null;
}

/** Read is what the person's read of a name gave, or why there is none. */
export type Read = RepositoryIdRead | { ok: false; why: "not read" };

function refusalOf(record: NamedRecords, read: Read): Refusal | undefined {
  if (!read.ok) return read.why === "HTTP 404" ? "not_visible" : read.why === "not read" ? "not_read" : "read_failed";
  if (record.undated || record.oldest === null) return "no_record_date";
  if (read.providerCreatedAt === null) return "no_created_date";
  if (read.providerCreatedAt >= record.oldest) return "created_after_records";
  if (record.runs.length > 1) return "runs_split";
  if (record.runs.some((run) => run.id !== read.id)) return "runs_disagree";
  if (record.seen.some((repository) => repository.id !== read.id)) return "seen_disagrees";
  return undefined;
}

/**
 * decide proposes a link for a name only when the repository is older than every record that uses it and nothing
 * contradicts it. `readable` names the repositories this person's reads returned: another one is given by its wboard ID
 * only, so nothing about a repository they cannot read is shown.
 */
export function decide(record: NamedRecords, read: Read, readable: ReadonlyMap<string, string>): ReportEntry {
  const { name, uses, oldest, newest } = record;
  const refusal = refusalOf(record, read) ?? null;
  const link = read.ok && !refusal ? read : undefined;
  const which = record.runs.map(
    (r) => `${readable.get(r.id) ?? `a repository you were not shown (${r.repo})`}: ${r.count}`,
  );
  return {
    name,
    uses,
    oldest,
    newest,
    decision: link ? "link" : "refused",
    id: link?.id ?? null,
    currentName: link?.name ?? null,
    createdAt: link?.providerCreatedAt ?? null,
    runs: link ? record.runs.reduce((sum, run) => sum + run.count, 0) : 0,
    renamed: link !== undefined && link.name.toLowerCase() !== name,
    refusal,
    detail: refusal === "runs_split" || refusal === "runs_disagree" ? `Runs: ${which.join("; ")}` : null,
  };
}

/** reportDigest is one hash over the whole list and what it left out, so a later step can store exactly what was seen. */
export function reportDigest(list: { entries: ReportEntry[]; cut: string[]; unreadable: object }): string {
  return sha256Hex(canonicalize(list as unknown as Canonical));
}
