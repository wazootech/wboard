import { type Canonical, canonicalize } from "@/core/log/canonical.ts";
import { sha256Hex } from "@/core/log/hash.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import type { Producer } from "@/core/verdict/producer.ts";
import type { Evidence, Finding } from "@/core/verdict/types.ts";

/** orNull writes an absent optional as null, because canonical JSON refuses undefined. */
function orNull<T>(value: T | undefined): T | null {
  return value === undefined ? null : value;
}

/** producerFields copies a producer field by field. */
function producerFields(p: Producer): Canonical {
  return {
    kind: p.kind,
    agentProfile: p.agentProfile,
    personProfile: p.personProfile,
    runId: p.runId,
    placement: p.placement,
    family: p.family,
    harness: p.harness,
    outputHash: p.outputHash,
  };
}

/** findingFields copies a finding field by field. */
function findingFields(f: Finding): Canonical {
  return { severity: f.severity, path: orNull(f.path), line: orNull(f.line), textHash: orNull(f.textHash) };
}

/** evidenceFields copies an evidence entry field by field. */
function evidenceFields(e: Evidence): Canonical {
  const control = e.negativeControl;
  return {
    kind: e.kind,
    pointer: e.pointer,
    grade: e.grade,
    stoppedAt: orNull(e.stoppedAt),
    negativeControl: control ? { mutation: control.mutation, observedFailure: control.observedFailure } : null,
    checks: orNull(e.checks),
    // formal has an open key set, so its entries are copied as they are.
    formal: e.formal ? Object.fromEntries(Object.entries(e.formal)) : null,
  };
}

/** carryFields copies a carry receipt, or null. */
function carryFields(c: VerdictRecord["carry"]): Canonical {
  if (!c) return null;
  const { fromVerdict, oldHead, newHead, oldBase, newBase } = c;
  return { fromVerdict, oldHead, newHead, oldBase, newBase };
}

/** verdictFields names every field of the record except `id`. Never a spread, so a stray field cannot be hashed. */
export function verdictFields(r: VerdictRecord): Canonical {
  const req = r.requirement;
  return {
    org: r.org,
    workItem: r.workItem,
    pullRequest: orNull(r.pullRequest),
    // Added only when present, so a record without them hashes as it always has.
    ...(r.workItemRef !== undefined && { workItemRef: r.workItemRef as unknown as Canonical }),
    ...(r.changeRef !== undefined && { changeRef: r.changeRef as unknown as Canonical }),
    delegationId: r.delegationId,
    patchIdentity: r.patchIdentity,
    headSha: r.headSha,
    baseSha: r.baseSha,
    gitPatchId: orNull(r.gitPatchId),
    definitionHash: r.definitionHash,
    checkpointId: r.checkpointId,
    supersedes: orNull(r.supersedes),
    carry: carryFields(r.carry),
    authorRunId: r.authorRunId,
    authorAgentProfile: r.authorAgentProfile,
    authorPersonProfile: r.authorPersonProfile,
    verifier: producerFields(r.verifier),
    countersignerProfile: orNull(r.countersignerProfile),
    sameFamily: r.sameFamily,
    status: r.status,
    inconclusiveReason: orNull(r.inconclusiveReason),
    findings: r.findings.map(findingFields),
    findingTotals: { blocking: r.findingTotals.blocking, minor: r.findingTotals.minor, nit: r.findingTotals.nit },
    checks: r.checks.map((c) => ({ name: c.name, status: c.status })),
    coverage: { covers: r.coverage.covers, syncHash: r.coverage.syncHash, syncBase: r.coverage.syncBase },
    evidence: r.evidence.map(evidenceFields),
    requirement: {
      minGrade: req.minGrade,
      coverage: req.coverage === "every_changed_path" ? req.coverage : { paths: req.coverage.paths },
      negativeControlFor: req.negativeControlFor,
    },
    recordedAt: r.recordedAt,
  };
}

/** verdictContentHash is SHA-256 over the canonical form of the record without its `id`, as hex. */
export function verdictContentHash(record: VerdictRecord): string {
  return sha256Hex(canonicalize(verdictFields(record)));
}
