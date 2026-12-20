import type { VerdictRecord } from "@/core/verdict/record.ts";
import { agentProfileParts } from "@/core/verdict/ids.ts";
import { fieldsRefusal, plainLine } from "@/core/verdict/fields.ts";
import { MAX_FINDINGS } from "@/core/verdict/finding-meta.ts";
import { NON_RUN_KINDS } from "@/core/verdict/producer.ts";
import type { Evidence } from "@/core/verdict/types.ts";

/** MAX_LINE is the longest an evidence pointer or a stoppedAt line may be. */
export const MAX_LINE = 200;

/** VerdictRefusal is why a record was refused at write time. Each reason is its own case. */
export type VerdictRefusal =
  | "same_run"
  | "same_agent_profile"
  | "non_run_producer_has_identity"
  | "unregistered_producer"
  | "inconclusive_without_reason"
  | "definition_hash_not_resolved"
  | "definition_stamp_mismatch"
  | "evidence_grade_out_of_range"
  | "evidence_text_too_long"
  | "not_checked_counted_as_holds"
  | "too_many_findings"
  | "pass_with_blocking"
  | "pass_with_notes_with_blocking"
  | "reviewer_run_without_run"
  | "producer_profile_mismatch"
  | "same_family_mismatch"
  | "vouched_check_not_holding"
  | "finding_totals_invalid"
  | "reason_on_decided_verdict"
  | "duplicate_check"
  | "field_not_metadata"
  | "pass_with_broken_check"
  | "field_not_integer"
  | "unknown_enum";

/** ValidationContext is what the delegation resolved: the definition hash, and the hashes it must not be. */
export interface ValidationContext {
  /** The resolved definition hash; null while the delegation is unstamped. */
  definitionHash: string | null;
  sourceHashes: readonly string[];
  envelopeHashes: readonly string[];
}

/** familyRefusal checks that the verifier's family and harness, and sameFamily, agree with the two profiles. */
function familyRefusal(r: VerdictRecord): VerdictRefusal | undefined {
  const v = r.verifier;
  const verifier = agentProfileParts(v.agentProfile);
  const author = agentProfileParts(r.authorAgentProfile);
  if (!verifier || !author) return "producer_profile_mismatch";
  if (v.family !== verifier.family || v.harness !== verifier.harness) return "producer_profile_mismatch";
  if (r.sameFamily !== "unknown" && r.sameFamily !== (author.family === verifier.family)) return "same_family_mismatch";
  return undefined;
}

/** producerRefusal checks the producer's separation from the author and its registration. */
function producerRefusal(r: VerdictRecord): VerdictRefusal | undefined {
  const v = r.verifier;
  if (v.runId !== null && v.runId === r.authorRunId) return "same_run";
  if (v.agentProfile === r.authorAgentProfile) return "same_agent_profile";
  const nonRun = NON_RUN_KINDS.includes(v.kind);
  if (nonRun && (v.personProfile !== null || v.runId !== null)) return "non_run_producer_has_identity";
  if (v.kind !== "reviewer_run" || !v.agentProfile.startsWith("reviewer:")) return "unregistered_producer";
  if (v.runId === null || v.personProfile === null || v.placement === null) return "reviewer_run_without_run";
  return familyRefusal(r);
}

/** definitionRefusal checks the record's definition hash against the resolved one. */
function definitionRefusal(r: VerdictRecord, c: ValidationContext): VerdictRefusal | undefined {
  const hash = r.definitionHash;
  if (hash !== null && (c.sourceHashes.includes(hash) || c.envelopeHashes.includes(hash))) {
    return "definition_hash_not_resolved";
  }
  if ((hash === null) !== (c.definitionHash === null)) return "definition_stamp_mismatch";
  return hash === c.definitionHash ? undefined : "definition_hash_not_resolved";
}

/** evidenceRefusal checks grades, text lengths, and that no not_checked check is vouched for. */
function evidenceRefusal(r: VerdictRecord): VerdictRefusal | undefined {
  const status = new Map(r.checks.map((c) => [c.name, c.status]));
  const lines = (e: Evidence): string[] => [
    e.pointer,
    e.stoppedAt ?? "",
    e.negativeControl?.mutation ?? "",
    e.negativeControl?.observedFailure ?? "",
    ...(e.checks ?? []),
    ...Object.entries(e.formal ?? {}).flat(),
  ];
  for (const e of r.evidence) {
    if (!Number.isInteger(e.grade) || e.grade < 1 || e.grade > 5) return "evidence_grade_out_of_range";
    if (lines(e).some((s) => s.length > MAX_LINE)) return "evidence_text_too_long";
    if (!lines(e).every(plainLine)) return "field_not_metadata";
    for (const name of e.checks ?? []) {
      if (status.get(name) === "not_checked") return "not_checked_counted_as_holds";
      if (status.get(name) !== "holds") return "vouched_check_not_holding";
    }
  }
  return undefined;
}

/** totalsRefusal checks each total is a non-negative integer at least the listed findings of that severity. */
function totalsRefusal(r: VerdictRecord): VerdictRefusal | undefined {
  for (const severity of ["blocking", "minor", "nit"] as const) {
    const total = r.findingTotals[severity];
    const listed = r.findings.filter((f) => f.severity === severity).length;
    if (!Number.isInteger(total) || total < listed) return "finding_totals_invalid";
  }
  return undefined;
}

/** statusRefusal checks that the status agrees with the findings and the reason. */
function statusRefusal(r: VerdictRecord): VerdictRefusal | undefined {
  if (r.findings.length > MAX_FINDINGS) return "too_many_findings";
  const totals = totalsRefusal(r);
  if (totals) return totals;
  if (r.status === "inconclusive" && !r.inconclusiveReason) return "inconclusive_without_reason";
  if (r.status !== "inconclusive" && r.inconclusiveReason) return "reason_on_decided_verdict";
  const blocking = r.findingTotals.blocking > 0 || r.findings.some((f) => f.severity === "blocking");
  if (blocking && r.status === "pass") return "pass_with_blocking";
  if (blocking && r.status === "pass_with_notes") return "pass_with_notes_with_blocking";
  if (r.status === "pass" && r.checks.some((c) => c.status === "broken")) return "pass_with_broken_check";
  return undefined;
}

/** validateVerdict returns the reason a record is refused at write time, or undefined when it may be appended. */
export function validateVerdict(record: VerdictRecord, context: ValidationContext): VerdictRefusal | undefined {
  return (
    producerRefusal(record) ??
    fieldsRefusal(record) ??
    statusRefusal(record) ??
    definitionRefusal(record, context) ??
    evidenceRefusal(record)
  );
}
