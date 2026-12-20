import type { VerdictRecord } from "@/core/verdict/record.ts";
import type { InconclusiveReason, Requirement, VerdictStatus } from "@/core/verdict/types.ts";

/** DEFAULT_REQUIREMENT is grade 2, every changed path, no negative control. */
export const DEFAULT_REQUIREMENT: Requirement = {
  minGrade: 2,
  coverage: "every_changed_path",
  negativeControlFor: [],
};

/** Waiver excuses a missed requirement. Its record is a later slice. */
export interface Waiver {
  reason: string;
  /** Epoch milliseconds. */
  expiresAt: number;
  approver: string;
}

/** Capped is a status after the requirement is applied. */
export interface Capped {
  status: VerdictStatus;
  inconclusiveReason?: InconclusiveReason;
}

/** requirementMiss is the first thing the requirement asks for that the record lacks, if any. */
function requirementMiss(record: VerdictRecord, changedPaths: readonly string[]): InconclusiveReason | undefined {
  const { requirement, evidence, coverage } = record;
  if (Math.max(0, ...evidence.map((e) => e.grade)) < requirement.minGrade) return "evidence_below_required_grade";
  for (const name of requirement.negativeControlFor) {
    if (!evidence.some((e) => e.negativeControl && e.checks?.includes(name))) return "negative_control_missing";
  }
  const wanted = requirement.coverage === "every_changed_path" ? changedPaths : requirement.coverage.paths;
  if (requirement.coverage === "every_changed_path" && wanted.length === 0) return "scope_not_checked";
  if (wanted.some((path) => !coverage.covers.includes(path))) return "scope_not_checked";
  return undefined;
}

/** waiverHolds is true for a waiver with a reason, an approver and an expiry still ahead. */
function waiverHolds(waiver: Waiver | undefined, now: number): boolean {
  return !!waiver && waiver.reason !== "" && waiver.approver !== "" && waiver.expiresAt > now;
}

/** capStatus caps a verdict at inconclusive when the requirement is missed, unless a live waiver covers it. */
export function capStatus(
  record: VerdictRecord,
  changedPaths: readonly string[],
  now: number,
  waiver?: Waiver,
): Capped {
  const miss = requirementMiss(record, changedPaths);
  const lowerable = record.status === "pass" || record.status === "pass_with_notes";
  if (!miss || waiverHolds(waiver, now) || !lowerable) {
    return { status: record.status, inconclusiveReason: record.inconclusiveReason };
  }
  return { status: "inconclusive", inconclusiveReason: miss };
}
