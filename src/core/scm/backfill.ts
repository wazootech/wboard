import type { RepositoryIdRead } from "@/core/scm/repository.ts";
import type { NamedRecords, StoredNames } from "@/core/scm/stored-names.ts";

/** WHY says each refusal in words. */
export const WHY = {
  not_visible:
    "GitHub shows you no such repository. It may be gone, or private and hidden from you: it answers both alike.",
  signed_out: "GitHub rejected your sign-in (401). Sign in again from settings.",
  forbidden: "GitHub refused the read (403). Your token may not reach that organization, or you hit a rate limit.",
  rate_limited: "GitHub's rate limit was reached (429). Try again later.",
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
  "forbidden",
  "rate_limited",
  "read_failed",
  "not_read",
]);

/** Flag is what a person should check about a link. */
export type Flag = "renamed" | "shared" | "unconfirmed";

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
  flags: Flag[];
  refusal: Refusal | null;
  /** detail names what contradicts the link. */
  detail: string | null;
}

/** Read is what the person's read of a name gave, or why there is none. */
export type Read = RepositoryIdRead | { ok: false; why: "not read" };

const FAILED: Partial<Record<string, Refusal>> = {
  "HTTP 401": "signed_out",
  "HTTP 403": "forbidden",
  "HTTP 404": "not_visible",
  "HTTP 429": "rate_limited",
  "HTTP 451": "legal",
  "not read": "not_read",
};

/** Seen is what the whole list and the registry say of the repositories that were read. */
interface Seen {
  readable: Map<string, string>;
  known: StoredNames["known"];
  stored: Map<string, NamedRecords[]>;
}

/** during says whether a time span meets the time of a name's records. An unknown oldest meets any. */
const during = ({ oldest, newest }: NamedRecords, first: number | null, last: number | null) =>
  oldest === null || first === null || (first <= newest! && oldest <= last!);

type Verdict = [Refusal, string | null] | undefined;

function refusalOf(record: NamedRecords, read: Read, seen: Seen): Verdict {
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
  const other = seen.known[read.id]?.find((k) => k.name !== record.name && during(record, k.first, k.last));
  if (other) return ["other_name", `Also known as ${other.name}`];
  const twin = seen.stored.get(read.id)?.find((n) => n !== record && during(record, n.oldest, n.newest));
  return twin && ["two_names", `Also stored as ${twin.name}`];
}

function decide(record: NamedRecords, read: Read, seen: Seen): ReportEntry {
  const { name, uses, oldest, newest } = record;
  const [refusal, detail] = refusalOf(record, read, seen) ?? [null, null];
  const link = read.ok && !refusal ? read : undefined;
  const runs = link ? record.runs.reduce((sum, run) => sum + run.count, 0) : 0;
  const flags: Flag[] = [];
  if (link && link.name.toLowerCase() !== name) flags.push("renamed");
  if (link && seen.stored.get(link.id)!.length > 1) flags.push("shared");
  if (link && runs === 0) flags.push("unconfirmed");
  return {
    name,
    uses,
    oldest,
    newest,
    decision: link ? "link" : "refused",
    id: link?.id ?? null,
    currentName: link?.name ?? null,
    createdAt: link?.providerCreatedAt ?? null,
    runs,
    flags,
    refusal,
    detail,
  };
}

/**
 * decideAll proposes a link for a name only when the repository is older than every record that uses it and nothing
 * contradicts it. Another repository is given by its wboard ID only, so nothing about one this person cannot read is
 * shown. `reads` are in the order of the names.
 */
export function decideAll({ names, known }: Pick<StoredNames, "names" | "known">, reads: Read[]): ReportEntry[] {
  const seen: Seen = { readable: new Map(), known, stored: new Map() };
  names.forEach((record, i) => {
    const read = reads[i]!;
    if (!read.ok) return;
    seen.readable.set(read.id, read.name);
    seen.stored.set(read.id, [...(seen.stored.get(read.id) ?? []), record]);
  });
  return names.map((record, i) => decide(record, reads[i]!, seen));
}
