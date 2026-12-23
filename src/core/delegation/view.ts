import { labelOf } from "@/core/delegation/bits.ts";
import type { Delegation, DelegationSpend, DelegationStatus } from "@/core/delegation/types.ts";

/** DelegationView is what a person or a session reads of a delegation: effective terms, labels, status, spend, and links. */
export interface DelegationView {
  id: string;
  workItem: string;
  status: DelegationStatus;
  delegator: string;
  /** terms are the effective terms: the granted ones after every logged narrowing. */
  terms: Delegation["effective"];
  /** labels are computed, never stored. */
  labels: { preset: string; payer: string; definition: string };
  grantedAt?: number;
  expiresAt: number;
  supersedes?: string;
  supersededBy?: string;
  parked?: Delegation["parked"];
  retracted?: Delegation["retracted"];
  spend?: DelegationSpend;
}

/** definitionLabel is `definition 3fa9c2…` (the first 6 hex), or says the delegation predates stamping. */
export const definitionLabel = (hash: string | null): string =>
  hash ? `definition ${hash.slice(0, 6)}…` : "not stamped (granted before #194)";

/** viewOf is the readable form of a delegation, with its spend when known. */
export function viewOf(d: Delegation, spend?: DelegationSpend): DelegationView {
  const { effective } = d;
  return {
    id: d.id,
    workItem: effective.workItem,
    status: d.status,
    delegator: d.delegator,
    terms: effective,
    labels: {
      preset: labelOf(effective.bits.value),
      payer: effective.payer.value.payer,
      definition: definitionLabel(effective.definitionHash),
    },
    ...(d.grantedAt !== undefined && { grantedAt: d.grantedAt }),
    expiresAt: effective.expiresAt.value,
    ...(d.supersedes && { supersedes: d.supersedes }),
    ...(d.supersededBy && { supersededBy: d.supersededBy }),
    ...(d.parked && { parked: d.parked }),
    ...(d.retracted && { retracted: d.retracted }),
    ...(spend && { spend }),
  };
}

const dollars = (cents: number) => `$${(cents / 100).toFixed(2).replace(/\.00$/, "")}`;

/** underLine is `under dlg_… (granted, $1.20 of $5)` for a run's line in `wboard_runs` (alias `wboard_sessions`). */
export function underLine(id: string, status: string, spent: number, ceiling: number): string {
  return `under ${id} (${status}, ${dollars(spent)} of ${dollars(ceiling)})`;
}

/** factoryLines says what the grant knows of the repository's factory, and nothing when that was never read. */
function factoryLines({ factory, noFactory }: Delegation["effective"]): string[] {
  if (noFactory) return ["no repository factory governed: the work item's repository had no factory.yaml at grant"];
  if (!factory) return [];
  const { name, specVersion, foreman, spawnableBy, spawnableByOmitted: omitted, ignored } = factory;
  const declared = spawnableBy?.map((d) => `${d.worker} [${d.names.join(", ")}]`).join("; ");
  return [
    `factory ${name} (spec ${specVersion})`,
    ...(foreman ? [`foreman ${foreman}: mapped to the coordinator preset, which routes nothing`] : []),
    ...(declared ? [`spawnableBy, recorded and not enforced by wboard: ${declared}`] : []),
    ...(omitted ? [`spawnableBy: ${omitted} entries, too long to record; wboard does not enforce them`] : []),
    ...(ignored.length > 0 ? [`ignored factory fields: ${ignored.join(", ")}`] : []),
  ];
}

/** viewText is a delegation view as lines a session can read. */
export function viewText(v: DelegationView): string {
  const spend = v.spend
    ? `spend ${dollars(v.spend.settledCents)} settled + ${dollars(v.spend.reservedCents)} reserved of ${dollars(v.spend.ceilingCents)}` +
      (v.spend.unknownRuns ? `, ${v.spend.unknownRuns} runs with no cost reading` : "")
    : "spend unknown";
  const chain = [v.supersedes && `supersedes ${v.supersedes}`, v.supersededBy && `superseded by ${v.supersededBy}`];
  const max = v.terms.maxWriteRuns.value;
  const runs = v.spend
    ? `write runs ${v.spend.writeRuns} of ${max} (${v.spend.fixerRuns} fixer)`
    : `max write runs ${max}`;
  const why = v.retracted?.reason ? ` (${v.retracted.reason})` : "";
  return [
    `${v.id} ${v.status}${why} on ${v.workItem}, delegator ${v.delegator}`,
    `preset ${v.labels.preset}, payer ${v.labels.payer}, expires ${new Date(v.expiresAt).toISOString()}`,
    runs,
    `model ${v.terms.model.value.chosen}, ${v.labels.definition}`,
    ...factoryLines(v.terms),
    spend,
    v.parked && `parked: ${v.parked.binding}, ${v.parked.decision}`,
    ...chain.filter(Boolean),
    ...(v.spend?.retries ?? []).map(
      (r) => `${r.run} retries ${r.retryOf} (${r.reason ?? r.ended ?? "no recorded reason"})`,
    ),
  ]
    .filter(Boolean)
    .join("\n");
}
