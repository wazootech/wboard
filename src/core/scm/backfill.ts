import { type Read, type Refusal, refusalOf, type Seen } from "@/core/scm/backfill-refusal.ts";
import type { NamedRecords, StoredNames } from "@/core/scm/stored-names.ts";
import type { ProviderRules } from "@/core/scm/naming.ts";
import { bindingKey } from "@/core/scm/repository.ts";
import type { ProviderRef } from "@/core/scm/types.ts";

/**
 * Flag marks a link: "renamed" and "shared" are for a person to check. "unconfirmed" and "confirmed_since" say how far
 * back the registry's own evidence goes.
 */
export type Flag = "renamed" | "shared" | "unconfirmed" | "confirmed_since";

/** ReportEntry is one name's line: a proposed link with what a person needs to judge it, or a refusal. */
export interface ReportEntry {
  /** provider is the instance the name belongs to. */
  provider: ProviderRef;
  name: string;
  uses: NamedRecords["uses"];
  oldest: number | null;
  newest: number | null;
  decision: "link" | "refused";
  /** id, currentName and createdAt are the provider's, and only there for a link. */
  id: string | null;
  currentName: string | null;
  createdAt: number | null;
  /** runs counts the recorded runs that confirm a link. */
  runs: number;
  flags: Flag[];
  /** confirmedSince is when wboard first recorded this repository under this name. */
  confirmedSince: number | null;
  refusal: Refusal | null;
  /** detail names what contradicts the link. */
  detail: string | null;
}

function decide(record: NamedRecords, read: Read, seen: Seen, rules: ProviderRules): ReportEntry {
  const { name, uses, oldest, newest } = record;
  const [refusal, detail] = refusalOf(record, read, seen, rules) ?? [null, null];
  const link = read.ok && !refusal ? read : undefined;
  const runs = link ? record.runs.reduce((sum, run) => sum + run.count, 0) : 0;
  const flags: Flag[] = [];
  if (link && rules.nameKey(link.name) !== name) flags.push("renamed");
  if (link && seen.stored.get(link.id)!.length > 1) flags.push("shared");
  // A record older than the first evidence may have meant another repository: the evidence says nothing about it.
  const known = link ? seen.known[bindingKey({ provider: rules.provider, id: link.id })] : undefined;
  const spans = (known ?? []).filter((k) => k.name === name);
  const confirmedSince = spans.length > 0 ? Math.min(...spans.map((k) => k.from ?? k.first)) : null;
  if (link && confirmedSince === null) flags.push("unconfirmed");
  else if (link && confirmedSince! > oldest!) flags.push("confirmed_since");
  return {
    provider: rules.provider,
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
    confirmedSince,
    refusal,
    detail,
  };
}

/**
 * decideAll proposes a link for a name only when the repository is older than every record that uses it and nothing
 * contradicts it. Another repository is given by its wboard ID only, so nothing about one this person cannot read is
 * shown. `reads` are in the order of the names, and `rules` are those of the provider they were made of.
 */
export function decideAll(
  { names, known }: Pick<StoredNames, "names" | "known">,
  reads: Read[],
  rules: ProviderRules,
): ReportEntry[] {
  const seen: Seen = { readable: new Map(), known, stored: new Map() };
  names.forEach((record, i) => {
    const read = reads[i]!;
    if (!read.ok) return;
    seen.readable.set(read.id, read.name);
    seen.stored.set(read.id, [...(seen.stored.get(read.id) ?? []), record]);
  });
  return names.map((record, i) => decide(record, reads[i]!, seen, rules));
}
