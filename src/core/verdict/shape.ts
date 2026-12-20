const COVERS_MAX = 1024;
// oxlint-disable-next-line no-control-regex -- the point is to refuse control characters
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const WORK_ITEM = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+#[0-9]{1,9}$/;
const POINTER = /^[A-Za-z0-9_.:/=+-]{1,200}$/;

/** coveredPath is true for a changed file's name as GitHub lists it: relative, one line, no `.` or `..` segment. */
export function coveredPath(path: string): boolean {
  if (path.length === 0 || path.length > COVERS_MAX || CONTROL.test(path) || path.startsWith("/")) return false;
  return !path.split("/").some((s) => s === "" || s === "." || s === "..");
}

/** workItemShape is true for `owner/repo#n`. */
export function workItemShape(s: string): boolean {
  return WORK_ITEM.test(s);
}

/** pointerShape is true for an ID or a content hash: no space, no `@`, no prose. */
export function pointerShape(s: string): boolean {
  return POINTER.test(s);
}

const isStr = (v: unknown): v is string => typeof v === "string";
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const strOrNull = (v: unknown): boolean => v === null || isStr(v);
const strOrAbsent = (v: unknown): boolean => v === undefined || isStr(v);

const isNum = (v: unknown): boolean => typeof v === "number";
const numOrAbsent = (v: unknown): boolean => v === undefined || isNum(v);
const strList = (v: unknown): boolean => Array.isArray(v) && v.every(isStr);
const strsAt = (o: Record<string, unknown>, keys: string[]): boolean => keys.every((k) => isStr(o[k]));

/** requirementMalformed is true when a requirement lacks a field the hash reads. */
function requirementMalformed(q: Record<string, unknown>): boolean {
  const cov = q.coverage;
  const covOk = cov === "every_changed_path" || (isObj(cov) && strList(cov.paths));
  const grade = q.minGrade;
  const gradeOk = typeof grade === "number" && Number.isInteger(grade) && grade >= 1 && grade <= 5;
  return !gradeOk || !covOk || !strList(q.negativeControlFor);
}

/** evidenceMalformed is true when an evidence entry lacks a field the hash reads. */
function evidenceMalformed(e: Record<string, unknown>): boolean {
  const nc = e.negativeControl;
  if (nc !== undefined && (!isObj(nc) || !strsAt(nc, ["mutation", "observedFailure"]))) return true;
  const formal = e.formal;
  if (formal !== undefined && (!isObj(formal) || !Object.values(formal).every(isStr))) return true;
  if (e.checks !== undefined && !strList(e.checks)) return true;
  return !strsAt(e, ["kind", "pointer"]) || !isNum(e.grade) || !strOrAbsent(e.stoppedAt);
}

/** findingMalformed is true when a finding lacks a field the hash reads. */
function findingMalformed(f: Record<string, unknown>): boolean {
  return !isStr(f.severity) || !strOrAbsent(f.path) || !numOrAbsent(f.line) || !strOrAbsent(f.textHash);
}

/** partsMalformed is true when a finding, check, evidence entry, carry or total lacks a field the hash reads. */
function partsMalformed(r: Record<string, unknown>): boolean {
  const t = r.findingTotals as Record<string, unknown>;
  if (!["blocking", "minor", "nit"].every((k) => isNum(t[k]))) return true;
  if ((r.findings as Record<string, unknown>[]).some(findingMalformed)) return true;
  if ((r.checks as Record<string, unknown>[]).some((c) => !strsAt(c, ["name", "status"]))) return true;
  if ((r.evidence as Record<string, unknown>[]).some(evidenceMalformed)) return true;
  const carry = r.carry;
  const carryKeys = ["fromVerdict", "oldHead", "newHead", "oldBase", "newBase"];
  return carry !== undefined && (!isObj(carry) || !strsAt(carry, carryKeys));
}

/** malformed is true when a record read from storage lacks the shape the types promise, so validation would throw. */
export function malformed(r: unknown): boolean {
  if (!isObj(r)) return true;
  const { verifier: v, coverage: c } = r;
  if (!isObj(v) || !isObj(c) || !isObj(r.findingTotals) || !isObj(r.requirement)) return true;
  const lists = [r.findings, r.checks, r.evidence, c.covers];
  if (!lists.every(Array.isArray)) return true;
  const strings = [r.org, r.workItem, r.headSha, r.baseSha, r.authorRunId, r.authorAgentProfile, r.authorPersonProfile];
  if (!strings.every(isStr) || !isStr(v.agentProfile) || !isStr(v.kind)) return true;
  if (!strOrNull(r.patchIdentity) || !strOrNull(r.definitionHash) || !strOrNull(r.checkpointId)) return true;
  if (!strOrNull(r.delegationId) || !strOrNull(v.runId) || !strOrNull(v.personProfile)) return true;
  if (!strOrAbsent(r.pullRequest) || !strOrAbsent(r.supersedes) || !strOrAbsent(r.countersignerProfile)) return true;
  const parts = [...(r.findings as unknown[]), ...(r.checks as unknown[]), ...(r.evidence as unknown[])];
  if (!parts.every(isObj) || !(c.covers as unknown[]).every(isStr)) return true;
  if (![c.syncHash, c.syncBase, v.family, v.harness, v.outputHash].every(isStr)) return true;
  const sameFamilyOk = typeof r.sameFamily === "boolean" || r.sameFamily === "unknown";
  if (!sameFamilyOk || !isStr(r.status) || !strOrAbsent(r.inconclusiveReason) || !strOrAbsent(r.gitPatchId))
    return true;
  if (!isNum(r.recordedAt) || !(v.placement === null || isStr(v.placement))) return true;
  return requirementMalformed(r.requirement as Record<string, unknown>) || partsMalformed(r);
}
