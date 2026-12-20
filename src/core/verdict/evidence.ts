import { plainLine } from "@/core/verdict/fields.ts";
import { pointerShape } from "@/core/verdict/shape.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import type { Evidence } from "@/core/verdict/types.ts";
import type { VerdictRefusal } from "@/core/verdict/validate.ts";

/** MAX_LINE is the longest an evidence pointer or a stoppedAt line may be. */
export const MAX_LINE = 200;

/** evidenceLines lists an entry's strings, pointer first. */
function evidenceLines(e: Evidence): string[] {
  return [
    e.pointer,
    e.stoppedAt ?? "",
    e.negativeControl?.mutation ?? "",
    e.negativeControl?.observedFailure ?? "",
    ...(e.checks ?? []),
    ...Object.entries(e.formal ?? {}).flat(),
  ];
}

/** evidenceRefusal checks grades, text shapes and lengths, and that no not_checked check is vouched for. */
export function evidenceRefusal(r: VerdictRecord): VerdictRefusal | undefined {
  const status = new Map(r.checks.map((c) => [c.name, c.status]));
  for (const e of r.evidence) {
    const lines = evidenceLines(e);
    if (!Number.isInteger(e.grade) || e.grade < 1 || e.grade > 5) return "evidence_grade_out_of_range";
    if (lines.some((s) => s.length > MAX_LINE)) return "evidence_text_too_long";
    if (!lines.every(plainLine) || !pointerShape(e.pointer)) return "field_not_metadata";
    if (lines.slice(1).some((s) => s.includes("@"))) return "field_not_metadata";
    for (const name of e.checks ?? []) {
      if (status.get(name) === "not_checked") return "not_checked_counted_as_holds";
      if (status.get(name) !== "holds") return "vouched_check_not_holding";
    }
  }
  return undefined;
}
