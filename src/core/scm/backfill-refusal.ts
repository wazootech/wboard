import type { RepositoryIdRead } from "@/core/scm/repository.ts";
import type { NamedRecords, StoredNames } from "@/core/scm/stored-names.ts";

/** WHY says each refusal in words. */
export const WHY = {
  not_visible:
    "GitHub shows you no such repository. It may be gone, or private and hidden from you: it answers both alike.",
  signed_out: "GitHub rejected your sign-in (401). Sign in again from settings.",
  forbidden: "GitHub refused the read (403): your token may not reach this repository or its organization.",
  rate_limited: "GitHub's rate limit was reached. Try again later.",
  legal: "GitHub will not serve this repository for legal reasons (451).",
  read_failed: "GitHub could not be read. Run the report again.",
  not_read: "Not read: the report reached its limit.",
  no_record_date: "A record that uses this name has no date, so the oldest is not known.",
  no_created_date: "GitHub gave no creation date.",
  created_after_records: "This repository was created after the oldest record, so the name meant another one then.",
  runs_split: "Runs under this name went to more than one repository.",
  runs_disagree: "Runs under this name went to a different repository from the one GitHub gives now.",
  seen_disagrees: "wboard has seen another repository under this name.",
  other_name: "wboard knows this repository by another name at the time of these records.",
  two_names: "Another stored name, used at the same time, leads to the same repository.",
};

/** Refusal is why a name is not linked. */
export type Refusal = keyof typeof WHY;

/** UNANSWERED are the refusals that a later read might not give, so a list holding one is not complete. */
export const UNANSWERED: ReadonlySet<Refusal | null> = new Set([
  "signed_out",
  "rate_limited",
  "read_failed",
  "not_read",
]);

/** Read is what the person's read of a name gave, or why there is none. */
export type Read = RepositoryIdRead | { ok: false; why: "not read" };

const FAILED: Partial<Record<string, Refusal>> = {
  "HTTP 401": "signed_out",
  "HTTP 403": "forbidden",
  "HTTP 403 rate limit": "rate_limited",
  "HTTP 404": "not_visible",
  "HTTP 429": "rate_limited",
  "HTTP 451": "legal",
  "not read": "not_read",
};

/** Seen is what the whole list and the registry say of the repositories that were read. */
export interface Seen {
  /** readable is the current name of each repository this person's reads returned. */
  readable: Map<string, string>;
  known: StoredNames["known"];
  stored: Map<string, NamedRecords[]>;
}

/** day is the date of a time, or "unknown". */
export const day = (at: number | null) => (at === null ? "unknown" : new Date(at).toISOString().slice(0, 10));

/** during says whether a time span meets the time of a name's records. An unknown oldest meets any. */
const during = ({ oldest, newest }: NamedRecords, first: number | null, last: number | null) =>
  oldest === null || first === null || (first <= newest! && oldest <= last!);

/** redirects says what GitHub does with each name: redirects it, or gives it as the current one. */
function redirects(current: string, names: string[]): string {
  const moved = names.filter((name) => name !== current.toLowerCase());
  if (moved.length === 0) return `GitHub gives ${current} as its current name.`;
  return moved.map((name) => `GitHub redirects ${name} to ${current}.`).join(" ");
}

/** Verdict is a refusal and what a person needs to judge it. */
export type Verdict = [Refusal, string | null] | undefined;

/** shared refuses a name whose repository has another name at the time of its records. */
function shared(record: NamedRecords, id: string, current: string, seen: Seen): Verdict {
  const records = `Records: ${record.name} ${day(record.oldest)} to ${day(record.newest)}`;
  const other = seen.known[id]?.find((k) => k.name !== record.name && during(record, k.first, k.last));
  if (other) {
    const recorded = `wboard recorded ${other.name} ${day(other.first)} to ${day(other.last)}`;
    return ["other_name", `${records}; ${recorded}. ${redirects(current, [record.name])}`];
  }
  const twin = seen.stored.get(id)?.find((n) => n !== record && during(record, n.oldest, n.newest));
  if (!twin) return undefined;
  const both = `${records}; ${twin.name} ${day(twin.oldest)} to ${day(twin.newest)}`;
  return ["two_names", `${both}. ${redirects(current, [record.name, twin.name])}`];
}

/** refusalOf is why a name is not linked to what was read for it, or undefined when nothing contradicts the link. */
export function refusalOf(record: NamedRecords, read: Read, seen: Seen): Verdict {
  if (!read.ok) return [FAILED[read.why] ?? "read_failed", null];
  if (record.undated || record.oldest === null) return ["no_record_date", null];
  if (read.providerCreatedAt === null) return ["no_created_date", null];
  // GitHub gives the second, so the repository may be as late as the end of it.
  if (Math.floor(read.providerCreatedAt / 1000) * 1000 + 999 >= record.oldest) return ["created_after_records", null];
  const runs = record.runs.map(
    (r) => `${seen.readable.get(r.id) ?? `a repository you were not shown (${r.repo})`}: ${r.count}`,
  );
  if (record.runs.length > 1) return ["runs_split", `Runs: ${runs.join("; ")}`];
  if (record.runs.some((run) => run.id !== read.id)) return ["runs_disagree", `Runs: ${runs.join("; ")}`];
  if (record.seen.some((repository) => repository.id !== read.id)) return ["seen_disagrees", null];
  return shared(record, read.id, read.name, seen);
}
