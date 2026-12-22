import type { ProviderRules } from "@/core/scm/naming.ts";
import { bindingKey, type RepositoryIdRead } from "@/core/scm/repository.ts";
import type { NamedRecords, StoredNames } from "@/core/scm/stored-names.ts";

/** whyOf says each refusal in words, naming the provider by its label. */
export const whyOf = (label: string) => ({
  not_visible: `${label} shows you no such repository. It may be gone, or private and hidden from you: it answers both alike.`,
  signed_out: `${label} rejected your sign-in (401). Sign in again from settings.`,
  forbidden: `${label} refused the read (403): your token may not reach this repository or its organization.`,
  rate_limited: `${label}'s rate limit was reached. Try again later.`,
  legal: `${label} will not serve this repository for legal reasons (451).`,
  read_failed: `${label} could not be read. Run the report again.`,
  not_read: "Not read: the report reached its limit.",
  no_record_date: "A record that uses this name has no date, so the oldest is not known.",
  no_created_date: `${label} gave no creation date.`,
  created_after_records: "This repository was created after the oldest record, so the name meant another one then.",
  runs_split: "Runs under this name went to more than one repository.",
  runs_disagree: `Runs under this name went to a different repository from the one ${label} gives now.`,
  seen_disagrees: "wboard has seen another repository under this name.",
  other_name: "wboard knows this repository by another name at the time of these records.",
  two_names: "Another stored name, used at the same time, leads to the same repository.",
});

/** Refusal is why a name is not linked. */
export type Refusal = keyof ReturnType<typeof whyOf>;

/** UNANSWERED are the refusals that a later read might not give, so a list holding one is not complete. */
export const UNANSWERED: ReadonlySet<Refusal | null> = new Set([
  "signed_out",
  "rate_limited",
  "read_failed",
  "not_read",
]);

/** Read is what the person's read of a name gave, or why there is none. */
export type Read = RepositoryIdRead | { ok: false; reason: "not_read" };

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
function redirects({ label, nameKey }: ProviderRules, current: string, names: string[]): string {
  const moved = names.filter((name) => name !== nameKey(current));
  if (moved.length === 0) return `${label} gives ${current} as its current name.`;
  return moved.map((name) => `${label} redirects ${name} to ${current}.`).join(" ");
}

/** Verdict is a refusal and what a person needs to judge it. */
export type Verdict = [Refusal, string | null] | undefined;

/** shared refuses a name whose repository has another name at the time of its records. */
function shared(record: NamedRecords, id: string, current: string, seen: Seen, rules: ProviderRules): Verdict {
  const records = `Records: ${record.name} ${day(record.oldest)} to ${day(record.newest)}`;
  const known = seen.known[bindingKey({ provider: rules.provider, id })];
  const other = known?.find((k) => k.name !== record.name && during(record, k.first, k.last));
  if (other) {
    const recorded = `wboard recorded ${other.name} ${day(other.first)} to ${day(other.last)}`;
    return ["other_name", `${records}; ${recorded}. ${redirects(rules, current, [record.name])}`];
  }
  const twin = seen.stored.get(id)?.find((n) => n !== record && during(record, n.oldest, n.newest));
  if (!twin) return undefined;
  const both = `${records}; ${twin.name} ${day(twin.oldest)} to ${day(twin.newest)}`;
  return ["two_names", `${both}. ${redirects(rules, current, [record.name, twin.name])}`];
}

/** refusalOf is why a name is not linked to what was read for it, or undefined when nothing contradicts the link. */
export function refusalOf(record: NamedRecords, read: Read, seen: Seen, rules: ProviderRules): Verdict {
  if (!read.ok) return [read.reason, null];
  if (record.undated || record.oldest === null) return ["no_record_date", null];
  if (read.providerCreatedAt === null) return ["no_created_date", null];
  if (rules.latestCreation(read.providerCreatedAt) >= record.oldest) return ["created_after_records", null];
  const runs = record.runs.map(
    (r) => `${seen.readable.get(r.id) ?? `a repository you were not shown (${r.repo})`}: ${r.count}`,
  );
  if (record.runs.length > 1) return ["runs_split", `Runs: ${runs.join("; ")}`];
  if (record.runs.some((run) => run.id !== read.id)) return ["runs_disagree", `Runs: ${runs.join("; ")}`];
  if (record.seen.some((repository) => repository.id !== read.id)) return ["seen_disagrees", null];
  return shared(record, read.id, read.name, seen, rules);
}
