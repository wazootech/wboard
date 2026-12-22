import { verdictRefsHold } from "@/core/scm/record-ref.ts";
import { safePath } from "@/core/verdict/finding-meta.ts";
import { coveredPath, pointerShape, workItemShape } from "@/core/verdict/shape.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import type { VerdictRefusal } from "@/core/verdict/validate.ts";

/** MAX_FIELD is the longest an identifier or hash field may be; none is prose. */
const MAX_FIELD = 200;
const HEX_DIGEST = /^[0-9a-f]{64}$/;
const CHECK_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;
/** CONTROL matches control characters, DEL and the Unicode line and paragraph separators. */
// oxlint-disable-next-line no-control-regex -- the point is to refuse control characters
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const STATUSES = ["pass", "pass_with_notes", "fail", "inconclusive"];
const SEVERITIES = ["blocking", "minor", "nit"];
const CHECK_STATUSES = ["holds", "broken", "not_checked"];
const REASONS = [
  "evidence_below_required_grade",
  "negative_control_missing",
  "spread_exceeds_effect",
  "limiter_unnamed",
  "coverage_stale",
  "verifier_unavailable",
  "scope_not_checked",
  "needs_person",
];
const EVIDENCE_KINDS = ["review", "ci", "live_run", "test", "measurement", "formal", "human"];
/** MAX_LIST caps the path and check-name lists a requirement may carry. */
const MAX_LIST = 1000;
const PLACEMENTS = [null, "cloud", "local", "human"];

/** plainLine is true for a string with no control character or line break. */
export function plainLine(s: string): boolean {
  return !CONTROL.test(s);
}

/** identifiers lists the fields that name a thing, each bounded and single-line. */
function identifiers(r: VerdictRecord): (string | null | undefined)[] {
  const v = r.verifier;
  return [
    r.org,
    r.workItem,
    r.pullRequest,
    r.patchIdentity,
    r.headSha,
    r.baseSha,
    r.gitPatchId,
    r.definitionHash,
    r.checkpointId,
    r.delegationId,
    r.authorRunId,
    r.authorAgentProfile,
    r.authorPersonProfile,
    r.supersedes,
    r.countersignerProfile,
    r.coverage.syncHash,
    r.coverage.syncBase,
    v.agentProfile,
    v.personProfile,
    v.runId,
    v.family,
    v.harness,
    v.outputHash,
    r.carry?.fromVerdict,
    r.carry?.oldHead,
    r.carry?.newHead,
    r.carry?.oldBase,
    r.carry?.newBase,
  ];
}

/** shapeRefusal refuses a record whose enums, numbers or identifiers are not what the types say. */
function shapeRefusal(r: VerdictRecord): VerdictRefusal | undefined {
  const known =
    STATUSES.includes(r.status) &&
    r.findings.every((f) => SEVERITIES.includes(f.severity)) &&
    r.checks.every((c) => CHECK_STATUSES.includes(c.status)) &&
    PLACEMENTS.includes(r.verifier.placement) &&
    (r.inconclusiveReason === undefined || REASONS.includes(r.inconclusiveReason)) &&
    r.evidence.every((e) => EVIDENCE_KINDS.includes(e.kind));
  if (!known) return "unknown_enum";
  const numbers = [r.recordedAt, ...Object.values(r.findingTotals), ...r.findings.map((f) => f.line ?? 0)];
  if (!numbers.every((n) => Number.isSafeInteger(n))) return "field_not_integer";
  const ids = identifiers(r).filter((s): s is string => typeof s === "string");
  if (!ids.every((s) => s.length <= MAX_FIELD && plainLine(s))) return "field_not_metadata";
  return refsRefusal(r);
}

/** refsRefusal refuses an ID, hash or ref that is not pointer-shaped, and a requirement that is prose. */
function refsRefusal(r: VerdictRecord): VerdictRefusal | undefined {
  const c = r.carry;
  const v = r.verifier;
  const refs = [
    r.headSha,
    r.baseSha,
    r.patchIdentity,
    c?.oldHead,
    c?.newHead,
    c?.oldBase,
    c?.newBase,
    r.checkpointId,
    r.delegationId,
    r.gitPatchId,
    r.authorRunId,
    r.authorPersonProfile,
    r.countersignerProfile,
    r.coverage.syncHash,
    r.coverage.syncBase,
    v.runId,
    v.personProfile,
    v.outputHash,
    ...r.evidence.flatMap((e) => Object.entries(e.formal ?? {}).flat()),
  ];
  if (!refs.every((s) => s === undefined || s === null || pointerShape(s))) return "field_not_metadata";
  if (r.pullRequest !== undefined && !workItemShape(r.pullRequest)) return "field_not_metadata";
  const q = r.requirement;
  const paths = q.coverage === "every_changed_path" ? [] : q.coverage.paths;
  if (paths.length > MAX_LIST || q.negativeControlFor.length > MAX_LIST) return "field_not_metadata";
  const ok = paths.every(coveredPath) && q.negativeControlFor.every((n) => CHECK_NAME.test(n));
  return ok ? undefined : "field_not_metadata";
}

/** fieldsRefusal refuses repeated or non-metadata names, paths and hashes, and any enum or number outside its type. */
export function fieldsRefusal(r: VerdictRecord): VerdictRefusal | undefined {
  const shape = shapeRefusal(r);
  if (shape) return shape;
  const names = new Set<string>();
  for (const c of r.checks) {
    if (names.has(c.name)) return "duplicate_check";
    names.add(c.name);
    if (!CHECK_NAME.test(c.name)) return "field_not_metadata";
  }
  for (const f of r.findings) {
    if (f.path !== undefined && !safePath(f.path)) return "field_not_metadata";
    if (f.textHash !== undefined && !HEX_DIGEST.test(f.textHash)) return "field_not_metadata";
  }
  if (!workItemShape(r.workItem) || !verdictRefsHold(r)) return "field_not_metadata";
  return r.coverage.covers.every(coveredPath) ? undefined : "field_not_metadata";
}
