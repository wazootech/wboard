import type { VerdictRecord } from "@/core/verdict/record.ts";
import type { VerdictRefusal } from "@/core/verdict/validate.ts";

/** MAX_FIELD is the longest a path or check name may be; neither is prose. */
const MAX_FIELD = 200;

/** HEX_DIGEST is a sha256 hex digest, the only form a finding textHash may take. */
const HEX_DIGEST = /^[0-9a-f]{64}$/;

/** isMetadata is true for a short, single-line string. */
function isMetadata(s: string): boolean {
  return s.length <= MAX_FIELD && !/[\r\n]/.test(s);
}

/** fieldsRefusal refuses repeated check names, over-long or multi-line names and paths, and a textHash that is not a digest. */
export function fieldsRefusal(r: VerdictRecord): VerdictRefusal | undefined {
  const names = new Set<string>();
  for (const c of r.checks) {
    if (names.has(c.name)) return "duplicate_check";
    names.add(c.name);
    if (!isMetadata(c.name)) return "field_not_metadata";
  }
  for (const f of r.findings) {
    if (!isMetadata(f.path ?? "")) return "field_not_metadata";
    if (f.textHash !== undefined && !HEX_DIGEST.test(f.textHash)) return "field_not_metadata";
  }
  return undefined;
}
